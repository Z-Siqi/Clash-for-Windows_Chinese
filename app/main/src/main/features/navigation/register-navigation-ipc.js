// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { normalizeExternalUrl } = require("../../../shared/core/network/external-url-policy");
const { DashboardDocumentLifetime } = require("../../core/native/dashboard-document-lifetime");
/** @typedef {import('../../core/native/dashboard-document-lifetime').DocumentOwner & {mainFrame:unknown}} NavigationOwner */
/**
 * @typedef {{getMainWindow:()=>{webContents:NavigationOwner}|null|undefined,
 * app:{getPath:(name:'home'|'exe'|'userData')=>string},fs:typeof import('node:fs'),path:typeof import('node:path'),
 * shell:{showItemInFolder:(file:string)=>unknown,openPath:(file:string)=>unknown,
 * openExternal:(url:string)=>unknown},allowExternalHttp?:()=>boolean,
 * platform?:NodeJS.Platform}} NavigationDependencies
 */

/** Owns external URL policy and asynchronous access to the two application data homes. */
class DashboardNavigation {
    #dependencies;
    #homes;
    /** @type {WeakMap<NavigationOwner,DashboardDocumentLifetime>} */
    #documents = new WeakMap();
    /** @param {NavigationDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
        this.#homes = [
            dependencies.path.resolve(dependencies.app.getPath("home"), ".config", "clash"),
            dependencies.path.resolve(dependencies.app.getPath("exe"), "..", "data")
        ];
    }
    /** @param {import('../../core/native/authorized-ipc').MainIpcEvent} event */
    #authorize(event) {
        const owner = this.#dependencies.getMainWindow()?.webContents;
        if (!owner || event.sender !== owner || event.senderFrame !== owner.mainFrame)
            throw Error("Invalid navigation sender");
        let lifetime = this.#documents.get(owner);
        if (!lifetime) {
            lifetime = new DashboardDocumentLifetime(owner, () => undefined);
            this.#documents.set(owner, lifetime);
        }
        return { lifetime, generation: lifetime.generation };
    }
    /** @param {import('../../core/native/authorized-ipc').MainIpcEvent} event @param {unknown} value */
    external(event, value) {
        this.#authorize(event);
        if (typeof value !== "string" || value.length > 8192) throw Error("Invalid external URL");
        const url = normalizeExternalUrl(value, {
            allowLoopbackHttp: true,
            allowHttp: this.#dependencies.allowExternalHttp?.() === true
        });
        if (!url) throw Error("Unsupported external URL");
        return this.#dependencies.shell.openExternal(url);
    }
    /** @param {import('../../core/native/authorized-ipc').MainIpcEvent} event @param {unknown} kind @param {unknown} home */
    folder(event, kind, home) {
        const document = this.#authorize(event);
        if (kind === "gui")
            return this.#dependencies.shell.showItemInFolder(this.#dependencies.app.getPath("userData"));
        if (kind !== "home" || typeof home !== "string" || !this.#homes.includes(this.#dependencies.path.resolve(home)))
            throw Error("Unsupported application folder");
        return this.#openHome(event, home, document);
    }
    /** @param {import('../../core/native/authorized-ipc').MainIpcEvent} event @param {string} home @param {{lifetime:DashboardDocumentLifetime,generation:number}} document */
    async #openHome(event, home, document) {
        const { fs } = this.#dependencies;
        if (!(await fs.promises.stat(home)).isDirectory()) throw Error("Unsupported application folder");
        const canonical = await this.#canonical(home);
        this.#authorize(event);
        if (document.lifetime.generation !== document.generation) throw Error("Navigation document was retired");
        return this.#dependencies.shell.openPath(canonical);
    }
    /** @param {string} file @returns {Promise<string>} */
    #canonical(file) {
        const { fs, platform = process.platform } = this.#dependencies;
        if (platform !== "win32") return fs.promises.realpath(file);
        // Retain Windows' legacy short-path canonical spelling without sync IO.
        return new Promise((resolve, reject) =>
            fs.realpath(file, (error, result) => (error ? reject(error) : resolve(result)))
        );
    }
}
/** @param {NavigationDependencies & {ipcMain:Pick<import('../../core/native/authorized-ipc').MainIpcTransport,'handle'>}} dependencies */
function registerNavigationIpc(dependencies) {
    const navigation = new DashboardNavigation(dependencies);
    dependencies.ipcMain.handle(IPC_CHANNELS.EXTERNAL_NAVIGATION, (event, value) => navigation.external(event, value));
    dependencies.ipcMain.handle(IPC_CHANNELS.APPLICATION_FOLDER, (event, kind, home) =>
        navigation.folder(event, kind, home)
    );
    return navigation;
}
module.exports = { registerNavigationIpc, DashboardNavigation };
