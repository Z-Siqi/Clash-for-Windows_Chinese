// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");

/** @typedef {{time?: string, mode?: string, [key: string]: unknown}} ObservedProfile */
/**
 * @typedef {object} ProfileObserverDependencies
 * @property {{read: () => {initializing: boolean, launching: boolean, restoring: boolean, detecting:
 * boolean, serviceBusy: boolean, mixin: boolean, tun: boolean, mixinType?: number, connMode?: boolean,
 * applying:boolean,directory:string,applyRevision:number,coreRevision:number,
 * suspended:boolean,stopping:boolean,connected:boolean,controller:number,api:unknown,
 * profiles: {index: number, files?: ObservedProfile[]}}, modeTask: (task: Promise<boolean|void>) => void,
 * launched: () => void}} state
 * @property {{resumeStartup: () => Promise<void>|undefined,ready: (current:()=>boolean)=>Promise<boolean>,refresh: (options?:{network:true}) => Promise<unknown>, recoverPort: () => Promise<unknown>, tray: () => void, proxy: () => unknown, closeConnections: () => Promise<unknown>, changeProfile: (index: number, profile: {time:string,mode:string},current:()=>boolean) => Promise<unknown>}} actions
 * @property {Pick<import("../../../shared/core/ipc/contracts").RendererIpc, "send">} ipc
 * @property {string | number | symbol} connectedStatus
 * @property {(event: "mixed-port" | "controller" | "interface" | "connected" | "disconnected" | "mode-cleanup") => void} report
 */

// Profile-related watchers share one lifetime and one mode revision. A slow
// connection close for an older mode must not overwrite a later accepted mode.
class HomeProfileObservers {
    /** @type {{applying: boolean} | undefined} */
    #wake;
    /** @param {ProfileObserverDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
        this.closed = false;
        this.modeRevision = 0;
    }
    refresh() {
        if (!this.closed) return this.dependencies.actions.refresh();
    }
    get wakePending() {
        return !!this.#wake;
    }
    /** @param {number} value */
    portChanged(value) {
        if (!this.closed && value === 0) return this.dependencies.actions.recoverPort();
    }
    mixedPortChanged() {
        if (this.closed) return;
        this.dependencies.report("mixed-port");
        return this.dependencies.actions.proxy();
    }
    controllerChanged() {
        if (this.closed) return;
        this.dependencies.report("controller");
    }
    interfaceChanged() {
        if (this.closed) return;
        const { state, report } = this.dependencies;
        report("interface");
        if (!state.read().detecting && !state.read().serviceBusy) return this.networkRefresh();
    }
    async networkRefresh() {
        const state = this.dependencies.state.read();
        if (!this.closed && (!this.#wake || this.#wake.applying) && !state.suspended && state.connected)
            return this.dependencies.actions.refresh({ network: true });
    }
    /** @param {string | number | symbol} value */
    async connectionChanged(value) {
        if (this.closed) return;
        const { state, actions, ipc, report, connectedStatus } = this.dependencies;
        const connected = value === connectedStatus;
        this.#wake = undefined;
        report(connected ? "connected" : "disconnected");
        ipc.send(IPC_CHANNELS.CLASH_CORE_STATUS_CHANGE, connected ? 0 : 1);
        if (!connected || state.read().initializing) return;
        const startup = actions.resumeStartup?.();
        if (startup) return startup;
        if (!state.read().suspended)
            await actions.refresh({ network: true }).catch(() => {
                // The apply owner reports failure without interrupting launch cleanup.
            });
        if (this.closed) return;
        state.launched();
        await actions.recoverPort();
    }
    /** @param {"mixin" | "tun"} feature @param {boolean} enabled */
    tunnelChanged(feature, enabled) {
        if (this.closed) return;
        const { state, actions, ipc } = this.dependencies;
        if (feature === "tun") actions.tray();
        const applying = !state.read().restoring ? this.refresh() : undefined;
        if (feature === "mixin") actions.tray();
        ipc.send(feature === "mixin" ? IPC_CHANNELS.MIXIN_CHANGED : IPC_CHANNELS.TUN_CHANGED, enabled);
        return applying;
    }
    mixinTextChanged() {
        const state = this.dependencies.state.read();
        const defaultYamlEdit = Number(state.mixinType || 0) === 0 && !state.launching && !state.restoring;
        if (state.mixin && (state.mixinType === 0 || defaultYamlEdit)) return this.refresh();
    }
    mixinCodeChanged() {
        const state = this.dependencies.state.read();
        if (state.mixin && state.mixinType === 1) return this.refresh();
    }
    /** @param {unknown} previous */
    tapChanged(previous) {
        const state = this.dependencies.state.read();
        if (previous !== undefined && !state.launching && !state.restoring) return this.refresh();
    }
    tunSettingsChanged() {
        if (this.dependencies.state.read().tun) return this.refresh();
    }
    /** @param {boolean} suspended */
    async resumed(suspended) {
        this.#wake = undefined;
        if (this.closed || suspended) return;
        const { state, actions } = this.dependencies;
        const before = state.read();
        // A disconnected controller already has a reconnect owner. A cached
        // Connected value from before sleep cannot authorize a new PUT.
        if (!before.connected || before.initializing || before.serviceBusy) return;
        this.#wake = { applying: false };
        const wake = this.#wake;
        const current = () => {
            const now = state.read();
            return (
                !this.closed &&
                this.#wake === wake &&
                !now.stopping &&
                !now.suspended &&
                now.connected &&
                !now.serviceBusy &&
                now.controller === before.controller &&
                now.api === before.api &&
                now.directory === before.directory &&
                now.coreRevision === before.coreRevision &&
                now.applyRevision === before.applyRevision
            );
        };
        try {
            if (!(await actions.ready(current)) || !current()) return;
            // Keep the wake visible to in-flight Proxies polls until apply settles.
            // Only the probe defers independent network refreshes.
            wake.applying = true;
            return await actions.refresh({ network: true });
        } catch {
            // The apply owner reports any failed PUT. Never replay a lost reply.
        } finally {
            if (this.#wake === wake) this.#wake = undefined;
        }
    }
    /** @param {string} mode */
    modeChanged(mode) {
        if (this.closed) return;
        const revision = ++this.modeRevision;
        const task = this.persistMode(mode, revision);
        this.dependencies.state.modeTask(task);
        return task;
    }
    /** @param {string} mode @param {number} revision */
    async persistMode(mode, revision) {
        const { state, actions, ipc } = this.dependencies;
        const { profiles, directory, applyRevision, coreRevision, api, controller, applying, connMode } = state.read();
        const { time, url } = profiles.files?.[profiles.index] || {};
        /** @param {ReturnType<typeof state.read>} latest */
        const sameSession = (latest) =>
            !this.closed &&
            !latest.stopping &&
            revision === this.modeRevision &&
            latest.api === api &&
            latest.controller === controller &&
            latest.directory === directory &&
            latest.applyRevision === applyRevision &&
            latest.coreRevision === coreRevision;
        actions.tray();
        ipc.send(IPC_CHANNELS.MODE_CHANGED, mode);
        // Mode is already live. Closing old connections is optional and
        // must not prevent saving that mode or reject the Vue watcher.
        if (connMode) {
            let failed;
            try {
                const result = await actions.closeConnections();
                const status = result && typeof result === "object" && "status" in result ? result.status : undefined;
                failed = result === false || (typeof status === "number" && (status < 200 || status >= 300));
            } catch {
                failed = true;
            }
            if (failed && sameSession(state.read())) this.dependencies.report("mode-cleanup");
        }
        // A mode restored from the candidate is already part of its profile.
        // Continue publishing tray state, but never copy it onto the saved card.
        if (!time || applying) return;
        const current = () => {
            const latest = state.read();
            return (
                sameSession(latest) &&
                !latest.applying &&
                latest.profiles.files?.[latest.profiles.index]?.time === time &&
                latest.profiles.files[latest.profiles.index].url === url
            );
        };
        if (!current()) return false;
        try {
            return (await actions.changeProfile(state.read().profiles.index, { time, mode }, current)) !== false;
        } catch {
            return false;
        }
    }
    dispose() {
        this.closed = true;
        this.modeRevision++;
    }
}

module.exports = { HomeProfileObservers };
