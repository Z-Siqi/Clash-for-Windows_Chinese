// @ts-check
"use strict";
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { sendToRenderer } = require("../../core/native/ipc-sender");
const { DashboardDocumentLifetime } = require("../../core/native/dashboard-document-lifetime");
/** @typedef {import('../../core/native/dashboard-document-lifetime').DocumentOwner & import('../../core/native/ipc-sender').RendererTarget & {mainFrame:unknown,isDestroyed?:()=>boolean}} WlanOwner */
/** @typedef {{owner:WlanOwner,frame:unknown,retired:boolean,unsubscribe?:()=>void}} WlanSubscription */
/** @typedef {{getMainWindow:()=>{webContents:WlanOwner}|null|undefined,networkChangeMonitor:Pick<import('./network-change-monitor').NetworkChangeMonitor,'subscribe'|'stop'>}} WlanStatusDependencies */

/** Relays network changes only to the dashboard document that subscribed. */
class WlanStatusRelay {
    #dependencies;
    #closed = false;
    /** @type {WlanSubscription|undefined} */ #subscription;
    /** @type {WeakSet<WlanOwner>} */ #observed = new WeakSet();
    /** @param {WlanStatusDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }
    /** @param {import('../../core/native/authorized-ipc').MainIpcEvent} event */
    subscribe(event) {
        const owner = this.#dependencies.getMainWindow()?.webContents;
        if (!owner || event.sender !== owner || event.senderFrame !== owner.mainFrame)
            throw Error("Network status request did not originate from the dashboard main frame");
        if (this.#closed) return;
        const current = this.#subscription;
        if (current && current.owner === owner && current.frame === owner.mainFrame && !current.retired) return;
        if (current) this.#retire(current);
        /** @type {WlanSubscription} */ const subscription = { owner, frame: owner.mainFrame, retired: false };
        this.#subscription = subscription;
        if (!this.#observed.has(owner)) {
            this.#observed.add(owner);
            new DashboardDocumentLifetime(owner, () => {
                if (this.#subscription?.owner === owner) this.#retire(this.#subscription);
            });
        }
        try {
            const unsubscribe = this.#dependencies.networkChangeMonitor.subscribe((error, status) =>
                this.#publish(subscription, error, status)
            );
            subscription.unsubscribe = unsubscribe;
            if (subscription.retired) unsubscribe();
        } catch (_error) {
            this.#publish(subscription, true);
            this.#retire(subscription);
        }
    }
    /** @param {WlanSubscription} subscription @param {unknown} error @param {import('./network-change-monitor').NetworkChange} [status] */
    #publish(subscription, error, status) {
        if (subscription.retired || this.#subscription !== subscription) return;
        const { owner, frame } = subscription;
        if (
            this.#closed ||
            this.#dependencies.getMainWindow()?.webContents !== owner ||
            owner.mainFrame !== frame ||
            owner.isDestroyed?.()
        ) {
            this.#retire(subscription);
            return;
        }
        try {
            if (error) sendToRenderer(owner, IPC_CHANNELS.WLAN_STATUS_LISTEN_ERROR, "CFW_NETWORK_MONITOR_UNAVAILABLE");
            else if (status) sendToRenderer(owner, IPC_CHANNELS.WLAN_STATUS_CHANGED, status);
        } catch (_failure) {
            this.#retire(subscription);
        }
    }
    /** @param {WlanSubscription} subscription */
    #retire(subscription) {
        if (subscription.retired) return;
        subscription.retired = true;
        if (this.#subscription === subscription) this.#subscription = undefined;
        subscription.unsubscribe?.();
    }
    close() {
        if (this.#closed) return;
        this.#closed = true;
        if (this.#subscription) this.#retire(this.#subscription);
        this.#dependencies.networkChangeMonitor.stop();
    }
}
/** @param {WlanStatusDependencies & {ipcMain:Pick<import('../../core/native/authorized-ipc').MainIpcTransport,'handle'>}} dependencies */
function registerWlanStatus(dependencies) {
    const relay = new WlanStatusRelay(dependencies);
    dependencies.ipcMain.handle(IPC_CHANNELS.WLAN_STATUS_WANTED, (event) => relay.subscribe(event));
    return () => relay.close();
}
module.exports = { registerWlanStatus, WlanStatusRelay };
