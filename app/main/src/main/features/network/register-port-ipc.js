// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");

const { parsePort } = require("../../../shared/core/network/tcp-port");
const { isTcpPortAvailable } = require("../../../shared/core/network/mixed-port-recovery");
const { isMixedPortAvailable } = require("../../core/network/mixed-port-availability");

/**
 * @typedef {{getMainWindow:()=>{webContents:{mainFrame:unknown}}|null|undefined,net:typeof import('node:net'),
 * dgram:typeof import('node:dgram'),getPort:(options:{host:string})=>Promise<number>,
 * clashApi:{getConfig:(options:{timeout:number})=>Promise<{status:number,data?:Record<string,unknown>}>},
 * permissionMayDiffer?:boolean}} PortDependencies
 */
/** Owns bounded host-authorized port probes; IPC never supplies a bind target. */
class LoopbackPorts {
    #pending = 0;
    /** @param {PortDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
    }
    /** @param {import('../../core/native/authorized-ipc').MainIpcEvent} event @param {unknown} operation @param {unknown} port */
    async execute(event, operation, port) {
        const { getMainWindow, net, dgram, getPort, clashApi, permissionMayDiffer = false } = this.dependencies;
        const owner = getMainWindow()?.webContents;
        if (!owner || event.sender !== owner || event.senderFrame !== owner.mainFrame)
            throw new Error("Invalid port request sender");
        if (!["available", "mixed-available", "random"].includes(String(operation)) || this.#pending >= 16)
            throw new Error("Port operation is unavailable");
        if (operation !== "random" && parsePort(port) === null) throw new Error("Invalid TCP port");
        this.#pending++;
        try {
            if (operation === "mixed-available") {
                // The renderer supplies only a port. Bind scope comes from the
                // authenticated core, never an arbitrary renderer socket target.
                const response = await clashApi.getConfig({ timeout: 1000 });
                if (response.status !== 200 || !response.data) throw new Error("Core configuration unavailable");
                return await isMixedPortAvailable({ net, dgram, port, config: response.data, permissionMayDiffer });
            }
            return operation === "random"
                ? await getPort({ host: "127.0.0.1" })
                : await isTcpPortAvailable({ net, port, host: "127.0.0.1", checkPort: undefined });
        } catch {
            throw new Error("Loopback port check failed");
        } finally {
            this.#pending--;
        }
    }
}
/** @param {PortDependencies & {ipcMain:Pick<import('../../core/native/authorized-ipc').MainIpcTransport,'handle'>}} dependencies */
function registerPortIpc(dependencies) {
    const ports = new LoopbackPorts(dependencies);
    dependencies.ipcMain.handle(IPC_CHANNELS.LOOPBACK_PORT, (event, operation, port) =>
        ports.execute(event, operation, port)
    );
}
module.exports = { registerPortIpc, LoopbackPorts };
