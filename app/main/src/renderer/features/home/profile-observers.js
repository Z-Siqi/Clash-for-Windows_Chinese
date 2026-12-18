// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");

/** @typedef {{time?: string, mode?: string, [key: string]: unknown}} ObservedProfile */
/**
 * @typedef {object} ProfileObserverDependencies
 * @property {{read: () => {initializing: boolean, launching: boolean, restoring: boolean, detecting:
 * boolean, serviceBusy: boolean, mixin: boolean, tun: boolean, mixinType?: number, connMode?: boolean,
 * profiles: {index: number, files?: ObservedProfile[]}}, modeTask: (task: Promise<void>) => void,
 * launched: () => void}} state
 * @property {{refresh: () => Promise<unknown>, recoverPort: () => Promise<unknown>, tray: () => void, proxy: () => unknown, closeConnections: () => Promise<unknown>, changeProfile: (index: number, profile: ObservedProfile) => Promise<unknown>}} actions
 * @property {Pick<import("../../../shared/core/ipc/contracts").RendererIpc, "send">} ipc
 * @property {string | number | symbol} connectedStatus
 * @property {(event: "mixed-port" | "controller" | "interface" | "connected" | "disconnected") => void} report
 */

// Profile-related watchers share one lifetime and one mode revision. A slow
// connection close for an older mode must not overwrite a later accepted mode.
class HomeProfileObservers {
    /** @param {ProfileObserverDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
        this.closed = false;
        this.modeRevision = 0;
    }
    refresh() {
        if (!this.closed) return this.dependencies.actions.refresh();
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
        if (!state.read().detecting && !state.read().serviceBusy) return this.refresh();
    }
    /** @param {string | number | symbol} value */
    async connectionChanged(value) {
        if (this.closed) return;
        const { state, actions, ipc, report, connectedStatus } = this.dependencies;
        const connected = value === connectedStatus;
        report(connected ? "connected" : "disconnected");
        ipc.send(IPC_CHANNELS.CLASH_CORE_STATUS_CHANGE, connected ? 0 : 1);
        if (!connected || state.read().initializing) return;
        await actions.refresh().catch(() => {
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
    resumed(suspended) {
        if (suspended) return;
        return this.refresh()?.catch(() => {
            // The apply owner retains the active profile and reports refresh failures.
        });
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
        actions.tray();
        ipc.send(IPC_CHANNELS.MODE_CHANGED, mode);
        if (state.read().connMode) await actions.closeConnections();
        if (this.closed || revision !== this.modeRevision) return;
        const { files = [], index = -1 } = state.read().profiles;
        if (index >= 0 && files.length > index) await actions.changeProfile(index, { ...files[index], mode });
    }
    dispose() {
        this.closed = true;
        this.modeRevision++;
    }
}

module.exports = { HomeProfileObservers };
