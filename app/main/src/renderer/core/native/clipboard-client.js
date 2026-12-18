// @ts-check
"use strict";
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
/** @typedef {Pick<import("../../../shared/core/ipc/contracts").RendererIpc, "invoke">} RendererIpc */
class ClipboardClient {
    #ipc;
    /** @param {RendererIpc} ipcRenderer */
    constructor(ipcRenderer) {
        this.#ipc = ipcRenderer;
        this.readText = this.readText.bind(this);
        this.writeText = this.writeText.bind(this);
    }
    /** @returns {Promise<string>} */
    readText() {
        return /** @type {Promise<string>} */ (this.#ipc.invoke(IPC_CHANNELS.CLIPBOARD, "readText"));
    }
    /** @param {unknown} value */
    writeText(value) {
        return this.#ipc.invoke(IPC_CHANNELS.CLIPBOARD, "writeText", String(value));
    }
}
/** @param {RendererIpc} ipcRenderer */
function createClipboardClient(ipcRenderer) {
    return new ClipboardClient(ipcRenderer);
}
module.exports = { ClipboardClient, createClipboardClient };
