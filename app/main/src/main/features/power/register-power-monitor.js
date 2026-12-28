// @ts-check
"use strict";
const { registerQuitCleanup } = require("../../core/native/quit-cleanup");

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { sendToRenderer } = require("../../core/native/ipc-sender");
/**
 * @typedef {{powerMonitor:{on:(event:'suspend'|'resume',listener:()=>void)=>unknown,
 * removeListener?:(event:'suspend'|'resume',listener:()=>void)=>unknown},
 * getMainWindow:()=>{webContents:import('../../core/native/ipc-sender').RendererTarget,
 * isDestroyed?:()=>boolean}|null|undefined,app?:{once:(event:'will-quit',
 * listener:()=>void)=>unknown}}} PowerMonitorDependencies
 */

/** Relays OS sleep transitions only to a current live dashboard. */
class PowerEventRelay {
    #dependencies;
    #disposed = false;
    /** @param {PowerMonitorDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
        dependencies.powerMonitor.on("suspend", this.suspend);
        dependencies.powerMonitor.on("resume", this.resume);
    }
    suspend = () => this.#send("suspend");
    resume = () => this.#send("resume");
    /** @param {'suspend'|'resume'} name */
    #send(name) {
        const window = this.#dependencies.getMainWindow();
        if (!this.#disposed && window && !window.isDestroyed?.())
            sendToRenderer(window.webContents, IPC_CHANNELS.POWER_EVENT, name);
    }
    dispose() {
        this.#disposed = true;
        this.#dependencies.powerMonitor.removeListener?.("suspend", this.suspend);
        this.#dependencies.powerMonitor.removeListener?.("resume", this.resume);
    }
}
/** @param {PowerMonitorDependencies} dependencies */
function registerPowerMonitor(dependencies) {
    const relay = new PowerEventRelay(dependencies);
    if (dependencies.app) registerQuitCleanup(dependencies.app, () => relay.dispose());
    return relay;
}
module.exports = { registerPowerMonitor, PowerEventRelay };
