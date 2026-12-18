// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { LoginItemRuntime } = require("./login-item-runtime");
/** @typedef {'home'|'exe'|'temp'|'userData'|'appData'|'logs'|'downloads'|'documents'} ApplicationPath */
/** @typedef {{webContents:{mainFrame:unknown},isMaximized:()=>boolean,unmaximize:()=>unknown}} CommandWindow */
/**
 * @typedef {{app:import('./login-item-runtime').LoginItemDependencies['app'] & {isPackaged:boolean,
 * isQuiting?:boolean,getPath:(name:ApplicationPath)=>string,getAppPath:()=>string,getName:()=>string,
 * relaunch:()=>unknown,exit:(code:number)=>unknown,quit:()=>unknown},
 * getMainWindow:()=>CommandWindow|null|undefined,fs:typeof import('node:fs'),path:typeof import('node:path'),
 * os:Pick<typeof import('node:os'),'release'>,stopCore?:()=>Promise<unknown>,preserveServiceOnQuit?:()=>unknown,
 * platform?:NodeJS.Platform,arch?:string}} ApplicationCommandDependencies
 */

/** Reads fixed runtime metadata asynchronously, with exists-style failure semantics. */
class RuntimeMetadata {
    /** @param {ApplicationCommandDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
    }
    async read() {
        const { fs, path, app, os, platform = process.platform, arch = process.arch } = this.dependencies;
        const portable = path.join(path.dirname(app.getPath("exe")), "data");
        let portableDataExists = false;
        try {
            await fs.promises.access(portable);
            portableDataExists = true;
        } catch (_error) {
            /* Missing or inaccessible portable data is reported as unavailable. */
        }
        return { platform, arch, release: os.release(), portableDataExists };
    }
}

/** Owns dashboard application commands and one in-flight explicit core-stop exit. */
class ApplicationCommands {
    #dependencies;
    #loginItems;
    #metadata;
    /** @type {Promise<unknown>|undefined} */
    #exiting;
    /** @type {number|undefined} */
    #exitCode;
    #quitting = false;
    /** @param {ApplicationCommandDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
        this.#loginItems = new LoginItemRuntime(dependencies);
        this.#metadata = new RuntimeMetadata(dependencies);
    }
    /** @param {import('../../core/native/authorized-ipc').MainIpcEvent} event */
    #authorize(event) {
        const window = this.#dependencies.getMainWindow();
        if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame)
            throw Error("Invalid application IPC sender");
        return window;
    }
    /** @param {import('../../core/native/authorized-ipc').MainIpcEvent} event @param {unknown} operation @param {unknown[]} args */
    execute(event, operation, args) {
        this.#authorize(event);
        const { app } = this.#dependencies;
        switch (operation) {
            case "getRuntimeInfo":
                return this.#metadata.read();
            case "isPackaged":
                return app.isPackaged;
            case "getPath": {
                if (
                    typeof args[0] !== "string" ||
                    !["home", "exe", "temp", "userData", "appData", "logs", "downloads", "documents"].includes(args[0])
                )
                    throw Error("Unsupported application path");
                return app.getPath(/** @type {ApplicationPath} */ (args[0]));
            }
            case "getAppPath":
                return app.getAppPath();
            case "getName":
                return app.getName();
            case "getVersion":
                return app.getVersion();
            case "setLoginItemSettings": {
                const value = args[0];
                if (
                    !value ||
                    typeof value !== "object" ||
                    !("openAtLogin" in value) ||
                    typeof value.openAtLogin !== "boolean"
                )
                    throw Error("Invalid login setting");
                return this.#loginItems.set(value.openAtLogin);
            }
            case "relaunch":
                return app.relaunch();
            case "exit": {
                const code = args[0];
                if (typeof code !== "number" || !Number.isInteger(code) || code < 0 || code > 255)
                    throw Error("Invalid application exit code");
                return this.#exit(code);
            }
            case "quit":
                return this.#quit();
        }
    }
    /** @param {number} code */
    #exit(code) {
        if (this.#exiting) {
            if (this.#exitCode !== code) throw Error("Application exit is already pending");
            return this.#exiting;
        }
        const { app, getMainWindow, stopCore } = this.#dependencies;
        const window = getMainWindow();
        if (window?.isMaximized()) window.unmaximize();
        if (code === 0) return this.#quit();
        if (!stopCore) return app.exit(code);
        this.#exitCode = code;
        this.#exiting = stopCore()
            .then(() => app.exit(code))
            .finally(() => {
                this.#exiting = undefined;
                this.#exitCode = undefined;
            });
        return this.#exiting;
    }
    #quit() {
        if (this.#quitting) return;
        this.#quitting = true;
        this.#dependencies.app.isQuiting = true;
        return this.#dependencies.app.quit();
    }
    /** @param {import('../../core/native/authorized-ipc').MainIpcEvent} event @param {unknown} mode */
    cleanupDone(event, mode) {
        this.#authorize(event);
        if (this.#quitting) return;
        if (mode === "lightweight") this.#dependencies.preserveServiceOnQuit?.();
        return this.#quit();
    }
}
/** @param {ApplicationCommandDependencies & {ipcMain:import('../../core/native/authorized-ipc').MainIpcTransport}} dependencies */
function registerApplicationIpc(dependencies) {
    const commands = new ApplicationCommands(dependencies);
    dependencies.ipcMain.handle(IPC_CHANNELS.APP, (event, operation, ...args) =>
        commands.execute(event, operation, args)
    );
    dependencies.ipcMain.on(IPC_CHANNELS.CLEANUP_DONE, (event, mode) => commands.cleanupDone(event, mode));
    return commands;
}
module.exports = { registerApplicationIpc, ApplicationCommands, RuntimeMetadata };
