// @ts-check
"use strict";
const { registerQuitCleanup } = require("../../core/native/quit-cleanup");

const { DashboardDocumentLifetime } = require("../../core/native/dashboard-document-lifetime");
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
/**
 * @typedef {{powerSaveBlocker:{start:(type:'prevent-app-suspension'|'prevent-display-sleep')=>number,
 * stop:(id:number)=>unknown},app?:{once:(event:'will-quit',listener:()=>void)=>unknown},
 * getMainWindow?:()=>{webContents:{on?:(name:string,
 * listener:(...args:unknown[])=>void)=>unknown}}|null|undefined}} PowerSaveDependencies
 */

/** Owns only the sleep blockers requested by the dashboard, separate from DHCP. */
class DashboardSleepBlockers {
    #dependencies;
    #closed = false;
    /** @type {Set<number>} */
    #owned = new Set();
    /** @type {import('../../core/native/dashboard-document-lifetime').DocumentOwner|undefined} */
    #owner;
    /** @type {WeakSet<import('../../core/native/dashboard-document-lifetime').DocumentOwner>} */
    #observed = new WeakSet();
    /** @param {PowerSaveDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }
    /** @param {unknown} operation @param {unknown[]} args */
    execute(operation, args) {
        if (this.#closed) throw Error("Dashboard sleep blockers are closed");
        this.#observe();
        if (operation === "start") {
            if (args[0] !== "prevent-app-suspension" && args[0] !== "prevent-display-sleep")
                throw Error("Invalid sleep blocker type");
            const id = this.#dependencies.powerSaveBlocker.start(args[0]);
            this.#owned.add(id);
            return id;
        }
        if (operation === "stop") {
            if (typeof args[0] !== "number" || !this.#owned.has(args[0])) return;
            this.#dependencies.powerSaveBlocker.stop(args[0]);
            this.#owned.delete(args[0]);
        }
    }
    #observe() {
        const owner = this.#dependencies.getMainWindow?.()?.webContents;
        if (!owner) return;
        if (this.#owner !== owner) {
            this.release();
            this.#owner = owner;
        }
        if (this.#observed.has(owner)) return;
        this.#observed.add(owner);
        new DashboardDocumentLifetime(owner, () => {
            if (this.#owner === owner) this.release();
        });
    }
    release() {
        for (const id of this.#owned) this.#dependencies.powerSaveBlocker.stop(id);
        this.#owned.clear();
    }
    close() {
        this.#closed = true;
        this.release();
    }
}
/** @param {PowerSaveDependencies & {ipcMain:Pick<import('../../core/native/authorized-ipc').MainIpcTransport,'handle'>}} dependencies */
function registerPowerSaveIpc(dependencies) {
    const blockers = new DashboardSleepBlockers(dependencies);
    dependencies.ipcMain.handle(IPC_CHANNELS.POWER_SAVE_BLOCKER, (_event, operation, ...args) =>
        blockers.execute(operation, args)
    );
    if (dependencies.app) registerQuitCleanup(dependencies.app, () => blockers.close());
    return blockers;
}
module.exports = { registerPowerSaveIpc, DashboardSleepBlockers };
