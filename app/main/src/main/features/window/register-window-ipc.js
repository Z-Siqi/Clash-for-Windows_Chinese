// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { WindowPinPolicy } = require("./pin-policy");
/**
 * @typedef {{close:()=>unknown,minimize:()=>unknown,maximize:()=>unknown,unmaximize:()=>unknown,
 * setAlwaysOnTop:(value:boolean)=>unknown,isAlwaysOnTop:()=>boolean,isVisible:()=>boolean,isMaximized:()=>boolean,
 * setFullScreen:(value:boolean)=>unknown,reload:()=>unknown,isDestroyed?:()=>boolean,
 * webContents:{toggleDevTools:()=>unknown}}} OperatedWindow
 */
/** @typedef {{getMainWindow:()=>OperatedWindow|null|undefined,app?:{commandLine?:{getSwitchValue:(name:string)=>string}},platform?:NodeJS.Platform,env?:Record<string,string|undefined>}} WindowOperationsDependencies */

/** Applies dashboard commands against current native state and compositor capability. */
class WindowOperations {
    #dependencies;
    #pinSupported;
    /** @param {WindowOperationsDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
        this.#pinSupported = new WindowPinPolicy({
            platform: dependencies.platform || process.platform,
            env: dependencies.env || process.env,
            ozonePlatform: dependencies.app?.commandLine?.getSwitchValue("ozone-platform") || ""
        }).supported();
    }
    #window() {
        const window = this.#dependencies.getMainWindow();
        if (!window || window.isDestroyed?.()) throw Error("Dashboard window is unavailable");
        return window;
    }
    /** @param {unknown} operation @param {unknown[]} args */
    execute(operation, args) {
        const window = this.#window();
        switch (operation) {
            case "close":
                return window.close();
            case "minimize":
                return window.minimize();
            case "maximize":
                return window.maximize();
            case "unmaximize":
                return window.unmaximize();
            case "setAlwaysOnTop":
                if (typeof args[0] !== "boolean" || args.length !== 1) throw Error("Invalid window pin request");
                if (!this.#pinSupported) return false;
                window.setAlwaysOnTop(args[0]);
                return window.isAlwaysOnTop();
            case "getPinState":
                return { supported: this.#pinSupported, pinned: this.#pinSupported && window.isAlwaysOnTop() };
            case "isVisible":
                return window.isVisible();
            case "isMaximized":
                return window.isMaximized();
            case "setFullScreen":
                if (typeof args[0] !== "boolean" || args.length !== 1) throw Error("Invalid fullscreen request");
                return window.setFullScreen(args[0]);
            case "reload":
                return window.reload();
        }
    }
    /** @param {unknown} operation */
    webContent(operation) {
        if (operation === "toggleDevTools") return this.#window().webContents.toggleDevTools();
    }
}
/** @param {WindowOperationsDependencies & {ipcMain:Pick<import('../../core/native/authorized-ipc').MainIpcTransport,'handle'>}} dependencies */
function registerWindowIpc(dependencies) {
    const operations = new WindowOperations(dependencies);
    dependencies.ipcMain.handle(IPC_CHANNELS.WINDOW, (_event, operation, ...args) =>
        operations.execute(operation, args)
    );
    dependencies.ipcMain.handle(IPC_CHANNELS.WEB_CONTENT, (_event, operation) => operations.webContent(operation));
    return operations;
}
module.exports = { registerWindowIpc, WindowOperations };
