// @ts-check
"use strict";
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
/** @typedef {Pick<import("../../../shared/core/ipc/contracts").RendererIpc, "invoke">} RendererIpc */
class PublicContentClient {
    #ipc;
    /** @param {{ipcRenderer: RendererIpc}} dependencies */
    constructor({ ipcRenderer }) {
        this.#ipc = ipcRenderer;
        this.getUpdate = this.getUpdate.bind(this);
        this.getAds = this.getAds.bind(this);
        this.getSnippets = this.getSnippets.bind(this);
    }
    getUpdate() {
        return this.#ipc.invoke(IPC_CHANNELS.PUBLIC_CONTENT, "update");
    }
    getAds() {
        return this.#ipc.invoke(IPC_CHANNELS.PUBLIC_CONTENT, "ads");
    }
    /** @param {string} section */
    getSnippets(section) {
        return this.#ipc.invoke(IPC_CHANNELS.PUBLIC_CONTENT, "snippets", section);
    }
}
/** @param {{ipcRenderer: RendererIpc}} dependencies */
function createPublicContentClient(dependencies) {
    return new PublicContentClient(dependencies);
}
module.exports = { PublicContentClient, createPublicContentClient };
