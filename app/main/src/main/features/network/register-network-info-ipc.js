// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { NetworkInterfaces } = require("./network-interfaces");
const { WlanInterfaces } = require("./wlan-interfaces");

/** @typedef {import('./network-interfaces').NetworkInterfaceDependencies & {getMainWindow:()=>{webContents:{mainFrame:unknown}}|null|undefined}} NetworkInformationDependencies */
/** Coalesces native queries without accepting renderer commands or arguments. */
class NetworkInformation {
    /** @type {Map<string,Promise<unknown>>} */
    #pending = new Map();
    /** @param {NetworkInformationDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
        this.interfaces = new NetworkInterfaces(dependencies);
        this.wlan = new WlanInterfaces(dependencies);
    }
    /** @param {import("../../core/native/authorized-ipc").MainIpcEvent} event @param {string} operation */
    execute(event, operation) {
        const owner = this.dependencies.getMainWindow()?.webContents;
        if (!owner || event.sender !== owner || event.senderFrame !== owner.mainFrame)
            throw new Error("Network information request did not originate from the dashboard main frame");
        if (operation === "interfaces") return this.interfaces.list();
        if (operation === "addresses") return this.dependencies.networkInterfaces();
        if (operation !== "defaultInterface" && operation !== "wlan")
            throw new Error("Unsupported network information operation");
        if (!this.#pending.has(operation)) {
            const query = operation === "defaultInterface" ? this.interfaces.detectDefault() : this.wlan.list();
            this.#pending.set(
                operation,
                query.finally(() => this.#pending.delete(operation))
            );
        }
        return this.#pending.get(operation);
    }
}
/** @param {NetworkInformationDependencies & {ipcMain:Pick<import("../../core/native/authorized-ipc").MainIpcTransport,"handle">}} dependencies */
function registerNetworkInfoIpc(dependencies) {
    const service = new NetworkInformation(dependencies);
    dependencies.ipcMain.handle(IPC_CHANNELS.NETWORK_INFO, (event, operation) =>
        service.execute(event, String(operation))
    );
}
module.exports = { registerNetworkInfoIpc, NetworkInformation };
