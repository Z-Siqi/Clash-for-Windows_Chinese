// @ts-check
"use strict";
const { registerQuitCleanup } = require("../../core/native/quit-cleanup");

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { sendToRenderer } = require("../../core/native/ipc-sender");
/**
 * @typedef {object} NativeThemeDependencies
 * @property {{shouldUseDarkColors:boolean,on:(name:'updated',listener:()=>void)=>unknown,removeListener?:(name:'updated',listener:()=>void)=>unknown}} nativeTheme
 * @property {()=>{webContents:import('../../core/native/ipc-sender').RendererTarget,isDestroyed?:()=>boolean}|null|undefined} getMainWindow
 * @property {{once:(name:'will-quit',listener:()=>void)=>unknown}} [app]
 */

/** Owns one native theme subscription for the current dashboard. */
class NativeThemeRelay {
    #dependencies;
    #closed = false;
    /** @param {NativeThemeDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
        dependencies.nativeTheme.on("updated", this.updated);
    }
    /** @param {unknown} operation */
    read(operation) {
        if (operation === "shouldUseDarkColors") return this.#dependencies.nativeTheme.shouldUseDarkColors;
    }
    updated = () => {
        const window = this.#dependencies.getMainWindow();
        if (this.#closed || !window || window.isDestroyed?.()) return;
        try {
            sendToRenderer(
                window.webContents,
                IPC_CHANNELS.NATIVE_THEME_UPDATED,
                this.#dependencies.nativeTheme.shouldUseDarkColors
            );
        } catch (_error) {
            /* Native updates can race a dashboard navigation or destruction. */
        }
    };
    close() {
        this.#closed = true;
        this.#dependencies.nativeTheme.removeListener?.("updated", this.updated);
    }
}
/** @param {NativeThemeDependencies & {ipcMain:Pick<import('../../core/native/authorized-ipc').MainIpcTransport,'handle'>}} dependencies */
function registerNativeThemeIpc(dependencies) {
    const relay = new NativeThemeRelay(dependencies);
    dependencies.ipcMain.handle(IPC_CHANNELS.NATIVE_THEME, (_event, operation) => relay.read(operation));
    if (dependencies.app) registerQuitCleanup(dependencies.app, () => relay.close());
    return relay;
}
module.exports = { registerNativeThemeIpc, NativeThemeRelay };
