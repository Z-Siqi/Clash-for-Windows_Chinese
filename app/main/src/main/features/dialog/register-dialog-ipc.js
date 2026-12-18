// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { DashboardDocumentLifetime } = require("../../core/native/dashboard-document-lifetime");
const { createTranslator } = require("../../../shared/core/i18n/language");
/** @typedef {{webContents:{mainFrame:unknown,on?:(name:string,listener:(...args:unknown[])=>void)=>unknown},isDestroyed?:()=>boolean}} DialogWindow */
/** @typedef {{window:DialogWindow,frame:unknown,generation:number}} DialogContext */
/**
 * @typedef {object} DialogDependencies
 * @property {()=>DialogWindow|null|undefined} getMainWindow
 * @property {{showMessageBox:(owner:DialogWindow,options:Record<string,unknown>)=>Promise<{response:number,checkboxChecked?:boolean}>,showOpenDialog:(owner:DialogWindow,options:Record<string,unknown>)=>Promise<{canceled:boolean,filePaths:string[]}>}} dialog
 * @property {()=>{ok:()=>string}} [getLanguage]
 */

/** Owns native dialog calls and rejects selections belonging to a retired dashboard. */
class DashboardDialogs {
    #dependencies;
    /** @type {WeakMap<DialogWindow['webContents'],number>} */
    #generations = new WeakMap();
    /** @param {DialogDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }
    /** @param {import('../../core/native/authorized-ipc').MainIpcEvent} event @returns {DialogContext} */
    #capture(event) {
        const window = this.#dependencies.getMainWindow();
        if (
            !window ||
            window.isDestroyed?.() ||
            event.sender !== window.webContents ||
            event.senderFrame !== window.webContents.mainFrame
        )
            throw Error("Invalid native dialog sender");
        const contents = window.webContents;
        if (!this.#generations.has(contents)) {
            this.#generations.set(contents, 0);
            new DashboardDocumentLifetime(contents, () =>
                this.#generations.set(contents, (this.#generations.get(contents) || 0) + 1)
            );
        }
        return { window, frame: contents.mainFrame, generation: this.#generations.get(contents) || 0 };
    }
    /** @param {DialogContext} context */
    #current(context) {
        const current = this.#dependencies.getMainWindow();
        return (
            current &&
            !current.isDestroyed?.() &&
            current.webContents === context.window.webContents &&
            current.webContents.mainFrame === context.frame &&
            this.#generations.get(current.webContents) === context.generation
        );
    }
    /** @param {import('../../core/native/authorized-ipc').MainIpcEvent} event @param {unknown} operation @param {unknown} input */
    execute(event, operation, input) {
        const context = this.#capture(event);
        if (!input || typeof input !== "object" || Array.isArray(input)) throw Error("Invalid native dialog options");
        const options = /** @type {Record<string,unknown>} */ (input);
        if (operation === "showMessageBox") return this.#message(context, options);
        if (operation === "showOpenDialogSync") return this.#paths(context, options);
    }
    /** @param {DialogContext} context @param {Record<string,unknown>} options */
    async #message(context, options) {
        const { dialog, getLanguage } = this.#dependencies;
        const result = await dialog.showMessageBox(context.window, {
            buttons: [getLanguage ? getLanguage().ok() : String(createTranslator(1).t("ok", {}))],
            ...options
        });
        return this.#current(context) ? result : { response: -1, checkboxChecked: false };
    }
    /** @param {DialogContext} context @param {Record<string,unknown>} options */
    async #paths(context, options) {
        // Preserve the legacy IPC operation name while using Electron's async API.
        const result = await this.#dependencies.dialog.showOpenDialog(context.window, options);
        return this.#current(context) && !result.canceled ? result.filePaths.slice() : undefined;
    }
}
/** @param {DialogDependencies & {ipcMain:Pick<import('../../core/native/authorized-ipc').MainIpcTransport,'handle'>}} dependencies */
function registerDialogIpc(dependencies) {
    const dialogs = new DashboardDialogs(dependencies);
    dependencies.ipcMain.handle(IPC_CHANNELS.DIALOG, (event, operation, options) =>
        dialogs.execute(event, operation, options)
    );
    return dialogs;
}
module.exports = { registerDialogIpc, DashboardDialogs };
