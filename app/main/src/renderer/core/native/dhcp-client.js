// @ts-check
"use strict";
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { bindClientMethods, responseRecord } = require("./client-support");
/** @typedef {(type:string,value?:unknown)=>void} DhcpListener */
/** @typedef {{hijackAddresses?:string[],hijackIdentityTokens?:string[],hijackDns?:string[]}} DhcpPolicy */
/** @typedef {{ipcRenderer:Pick<import("../../../shared/core/ipc/contracts").RendererIpc,"invoke"|"on"> & Partial<Pick<import("../../../shared/core/ipc/contracts").RendererIpc,"removeListener">>}} DhcpDependencies */
class DhcpClient {
    #ipc;
    /** @type {import("../../../shared/core/ipc/contracts").IpcListener} */
    #receive;
    #closed = false;
    /** @type {DhcpListener | undefined} */
    #listener;
    /** @param {DhcpDependencies} dependencies */
    constructor({ ipcRenderer }) {
        this.#ipc = ipcRenderer;
        bindClientMethods(this, ["dispose", "start", "stop", "updatePolicy"]);
        this.#receive = (_event, message) => {
            const event = responseRecord(message);
            if (typeof event.type === "string") this.#listener?.(event.type, event.value);
        };
        this.#ipc.on(IPC_CHANNELS.DHCP_EVENT, this.#receive);
    }
    dispose() {
        if (this.#closed) return;
        this.#closed = true;
        this.#ipc.removeListener?.(IPC_CHANNELS.DHCP_EVENT, this.#receive);
        if (this.#listener)
            this.#ipc.invoke(IPC_CHANNELS.DHCP, "stop").catch(() => {
                /* The main process also stops DHCP when its owning renderer closes. */
            });
        this.#listener = undefined;
    }
    /** @param {DhcpPolicy & {config: Record<string,unknown>}} request @param {DhcpListener} onEvent */
    async start(request, onEvent) {
        if (this.#closed) throw new Error("DHCP client has been disposed");
        this.#listener = onEvent;
        try {
            await this.#ipc.invoke(IPC_CHANNELS.DHCP, "start", request);
        } catch (error) {
            if (this.#listener === onEvent) this.#listener = undefined;
            throw error;
        }
    }
    async stop() {
        this.#listener = undefined;
        await this.#ipc.invoke(IPC_CHANNELS.DHCP, "stop");
    }
    /** @param {DhcpPolicy} request */
    updatePolicy(request) {
        return this.#ipc.invoke(IPC_CHANNELS.DHCP, "policy", request);
    }
}
/** @param {DhcpDependencies} dependencies */
function createDhcpClient(dependencies) {
    return new DhcpClient(dependencies);
}
module.exports = { DhcpClient, createDhcpClient };
