// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { sendToRenderer } = require("../../core/native/ipc-sender");
/** @typedef {{preventDefault:()=>void}} WindowCloseEvent */
/**
 * @typedef {{on:(event:string,listener:(event:WindowCloseEvent)=>unknown)=>unknown,removeListener?:(event:string,
 * listener:(event:WindowCloseEvent)=>unknown)=>unknown,isDestroyed?:()=>boolean,
 * webContents:import('../../core/native/ipc-sender').RendererTarget,isMaximized:()=>boolean,unmaximize:()=>unknown,
 * isFullScreen:()=>boolean,setFullScreen:(value:boolean)=>unknown,blur:()=>unknown,hide:()=>unknown,
 * minimize:()=>unknown}} LifecycledWindow
 */
/** @typedef {{mainWindow:LifecycledWindow,app:{isQuiting?:boolean,dock?:{show:()=>unknown,hide:()=>unknown}},globalShortcut:{unregisterAll:()=>unknown},getTray:()=>unknown,requiresDesktop?:()=>boolean,platform?:NodeJS.Platform}} MainWindowLifecycleDependencies */

/** Owns close-to-tray, explicit quit and dashboard lifecycle notifications. */
class MainWindowLifecycle {
    #dependencies;
    #disposed = false;
    /** @type {Map<string,(event:WindowCloseEvent)=>unknown>} */
    #bindings = new Map();
    /** @param {MainWindowLifecycleDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }
    install() {
        if (this.#bindings.size || this.#disposed) return this;
        this.#bind("hide", () => this.#send("hide"));
        this.#bind("show", () => {
            if (this.#platform() === "darwin") this.#dependencies.app.dock?.show();
            this.#send("show");
        });
        this.#bind("close", (event) => this.close(event));
        for (const name of ["maximize", "unmaximize", "enter-full-screen", "leave-full-screen"])
            this.#bind(name, () => this.#send(name));
        this.#bind("session-end", (event) => this.sessionEnd(event));
        this.#bind("closed", () => this.dispose());
        return this;
    }
    #platform() {
        return this.#dependencies.platform || process.platform;
    }
    /** @param {string} name @param {(event:WindowCloseEvent)=>unknown} listener */
    #bind(name, listener) {
        this.#bindings.set(name, listener);
        this.#dependencies.mainWindow.on(name, listener);
    }
    /** @param {string} name */
    #send(name) {
        if (!this.#disposed && !this.#dependencies.mainWindow.isDestroyed?.())
            sendToRenderer(this.#dependencies.mainWindow.webContents, IPC_CHANNELS.WINDOW_EVENT, name);
    }
    /** @param {WindowCloseEvent} event */
    close(event) {
        if (this.#disposed) return;
        const { mainWindow, app, globalShortcut, getTray } = this.#dependencies;
        if (app.isQuiting) {
            if (mainWindow.isMaximized()) mainWindow.unmaximize();
            globalShortcut.unregisterAll();
            // Let app.quit reach will-quit cleanup before the process exits.
            return false;
        }
        event.preventDefault();
        if (this.#platform() === "darwin" && mainWindow.isFullScreen()) {
            mainWindow.setFullScreen(false);
            return;
        }
        // Only this notification asks Home to enter lightweight mode.
        // Native hide/minimize and an explicit quit keep their normal paths.
        if (!this.#dependencies.requiresDesktop?.()) this.#send("close");
        if (getTray()) {
            mainWindow.blur();
            mainWindow.hide();
            if (this.#platform() === "darwin") app.dock?.hide();
        } else mainWindow.minimize();
        return false;
    }
    /** @param {WindowCloseEvent} event */
    sessionEnd(event) {
        const { mainWindow } = this.#dependencies;
        if (this.#disposed || mainWindow.isDestroyed?.()) return;
        if (mainWindow.isMaximized()) mainWindow.unmaximize();
        event.preventDefault();
        sendToRenderer(mainWindow.webContents, IPC_CHANNELS.APP_EXIT);
    }
    dispose() {
        this.#disposed = true;
        for (const [name, listener] of this.#bindings) this.#dependencies.mainWindow.removeListener?.(name, listener);
        this.#bindings.clear();
    }
}
/** @param {MainWindowLifecycleDependencies} dependencies */
function registerMainWindowLifecycle(dependencies) {
    return new MainWindowLifecycle(dependencies).install();
}
module.exports = { registerMainWindowLifecycle, MainWindowLifecycle };
