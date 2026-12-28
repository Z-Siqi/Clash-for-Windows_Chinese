// @ts-check
"use strict";
const { registerQuitCleanup } = require("../../core/native/quit-cleanup");

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { sendToRenderer } = require("../../core/native/ipc-sender");
/** @typedef {{preventDefault:()=>void}} ShutdownEvent */
/**
 * @typedef {{powerMonitor:{on:(event:'shutdown',listener:(event:ShutdownEvent)=>void)=>unknown,
 * removeListener?:(event:'shutdown',listener:(event:ShutdownEvent)=>void)=>unknown},app:{isQuiting?:boolean,
 * quit:()=>unknown,once?:(event:'will-quit',listener:()=>void)=>unknown},
 * getMainWindow:()=>{webContents:import('../../core/native/ipc-sender').RendererTarget,isDestroyed?:()=>boolean,
 * isMaximized:()=>boolean,unmaximize:()=>unknown}|null|undefined,setTimeoutFn?:(callback:()=>void,
 * delay:number)=>unknown,clearTimeoutFn?:(timer:unknown)=>void}} ShutdownDependencies
 */

/** Owns one graceful shutdown request and its bounded native fallback. */
class ShutdownCoordinator {
    #dependencies;
    #requested = false;
    #disposed = false;
    /** @type {unknown} */
    #timer;
    /** @param {ShutdownDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
        dependencies.powerMonitor.on("shutdown", this.request);
    }
    /** @param {ShutdownEvent} event */
    request = (event) => {
        if (this.#disposed) return;
        event.preventDefault();
        if (this.#requested) return;
        this.#requested = true;
        const window = this.#dependencies.getMainWindow();
        if (!window || window.isDestroyed?.()) return this.#quit();
        sendToRenderer(window.webContents, IPC_CHANNELS.APP_EXIT);
        this.#timer = (this.#dependencies.setTimeoutFn || setTimeout)(() => this.#quit(), 5000);
    };
    #quit() {
        if (this.#disposed) return;
        this.#timer = undefined;
        const window = this.#dependencies.getMainWindow();
        if (window && !window.isDestroyed?.() && window.isMaximized()) window.unmaximize();
        this.#dependencies.app.isQuiting = true;
        this.#dependencies.app.quit();
    }
    dispose() {
        this.#disposed = true;
        if (this.#timer !== undefined) {
            if (this.#dependencies.clearTimeoutFn) this.#dependencies.clearTimeoutFn(this.#timer);
            else clearTimeout(/** @type {ReturnType<typeof setTimeout>} */ (this.#timer));
        }
        this.#timer = undefined;
        this.#dependencies.powerMonitor.removeListener?.("shutdown", this.request);
    }
}
/** @param {ShutdownDependencies} dependencies */
function registerShutdownHandler(dependencies) {
    const coordinator = new ShutdownCoordinator(dependencies);
    if (dependencies.app.once) registerQuitCleanup(dependencies.app, () => coordinator.dispose());
    return coordinator;
}
module.exports = { registerShutdownHandler, ShutdownCoordinator };
