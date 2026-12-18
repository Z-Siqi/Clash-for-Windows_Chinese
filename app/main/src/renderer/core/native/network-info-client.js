// @ts-check
"use strict";
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
/** @typedef {Pick<import("../../../shared/core/ipc/contracts").RendererIpc, "invoke">} RendererIpc */
class NetworkInfoClient {
    #ipc;
    /** @param {{ipcRenderer: RendererIpc}} dependencies */
    constructor({ ipcRenderer }) {
        this.#ipc = ipcRenderer;
        this.getNetworkInterfaces = this.getNetworkInterfaces.bind(this);
        this.getNetworkAddresses = this.getNetworkAddresses.bind(this);
        this.getDefaultInterface = this.getDefaultInterface.bind(this);
        this.getWlanInterfaces = this.getWlanInterfaces.bind(this);
    }
    /** @returns {Promise<{name: string, address: string}[]>} */
    getNetworkInterfaces() {
        return /** @type {Promise<{name: string, address: string}[]>} */ (
            this.#ipc.invoke(IPC_CHANNELS.NETWORK_INFO, "interfaces")
        );
    }
    /** @returns {Promise<NodeJS.Dict<import("node:os").NetworkInterfaceInfo[]>>} */
    getNetworkAddresses() {
        return /** @type {Promise<NodeJS.Dict<import("node:os").NetworkInterfaceInfo[]>>} */ (
            this.#ipc.invoke(IPC_CHANNELS.NETWORK_INFO, "addresses")
        );
    }
    /** @returns {Promise<string | null>} */
    getDefaultInterface() {
        return /** @type {Promise<string | null>} */ (this.#ipc.invoke(IPC_CHANNELS.NETWORK_INFO, "defaultInterface"));
    }
    async getWlanInterfaces() {
        const rows = await this.#ipc.invoke(IPC_CHANNELS.NETWORK_INFO, "wlan");
        if (!Array.isArray(rows)) return [];
        return rows.filter(
            /** @returns {row is Record<string,string> & {SSID:string}} */ (row) => row && typeof row.SSID === "string"
        );
    }
}
/** @param {{ipcRenderer: RendererIpc}} dependencies */
function createNetworkInfoClient(dependencies) {
    return Object.freeze(new NetworkInfoClient(dependencies));
}
module.exports = { NetworkInfoClient, createNetworkInfoClient };
