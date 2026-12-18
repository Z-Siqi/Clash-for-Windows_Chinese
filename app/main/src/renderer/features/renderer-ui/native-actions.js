// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { createTranslator } = require("../../../shared/core/i18n/language");
const { normalizeExternalUrl } = require("../../../shared/core/network/external-url-policy");

/**
 * @typedef {{
 *     ipcRenderer: Pick<import("../../../shared/core/ipc/contracts").RendererIpc, "invoke">;
 *     getSettings: () => { showNotifications?: boolean; allowHttpExternalLinks?: boolean };
 *     Notification: typeof Notification;
 *     shell: { openExternal: (url: string) => Promise<unknown> };
 *     getLanguage: () => number;
 * }} NativeDependencies
 */
class NativeActions {
    #deps;
    /** @param {NativeDependencies} dependencies */
    constructor(dependencies) {
        this.#deps = dependencies;
        this.showMessageBox = this.showMessageBox.bind(this);
        this.notify = this.notify.bind(this);
        this.confirmOpenExternal = this.confirmOpenExternal.bind(this);
    }
    /** @param {Partial<import("electron").MessageBoxOptions>} options @returns {Promise<import("electron").MessageBoxReturnValue>} */
    async showMessageBox(options) {
        return /** @type {Promise<import("electron").MessageBoxReturnValue>} */ (
            this.#deps.ipcRenderer.invoke(IPC_CHANNELS.DIALOG, "showMessageBox", {
                title: "Clash for Windows",
                ...options
            })
        );
    }
    /** @param {string} title @param {string} [body] @param {(NotificationOptions & {hideWindowOnClick?:boolean})|null} [options] @param {()=>void} [onClick] */
    notify(
        title,
        body = "",
        options = null,
        onClick = () => {
            /* No action is required for a notification without a click handler. */
        }
    ) {
        const { getSettings, Notification, ipcRenderer } = this.#deps;
        if (!getSettings().showNotifications) return;
        const notification = new Notification(title, { body, silent: true, ...options });
        notification.onclick = () => {
            if (options?.hideWindowOnClick !== true) ipcRenderer.invoke(IPC_CHANNELS.WINDOW_CONTROL, "show");
            onClick();
        };
    }
    /** @param {string} url */
    async confirmOpenExternal(url) {
        const { shell, getSettings, getLanguage } = this.#deps;
        const safeUrl = normalizeExternalUrl(url, {
            allowLoopbackHttp: true,
            allowHttp: getSettings()?.allowHttpExternalLinks === true
        });
        if (!safeUrl) return false;
        const labels = createTranslator(getLanguage);
        const result = await this.showMessageBox({
            type: "question",
            buttons: [labels.no(), labels.yes()],
            message: labels.askOpenURL(),
            detail: safeUrl
        });
        if (result.response === 1) await shell.openExternal(safeUrl);
        return result.response === 1;
    }
}
/** @param {NativeDependencies} dependencies */
function createNativeActions(dependencies) {
    return new NativeActions(dependencies);
}
module.exports = { NativeActions, createNativeActions };
