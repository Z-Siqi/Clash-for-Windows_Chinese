// @ts-check
"use strict";

const { parsePort } = require("./tcp-port");

/** @typedef {{getConfig:(options?:{timeout?:number})=>Promise<{status:number,data:Record<string,unknown>}>,patchConfig:(config:Record<string,unknown>)=>Promise<{status:number}>}} PortApi */
/** @typedef {{net?:typeof import("node:net"),port:unknown,host?:string,checkPort?:(port:number)=>boolean|Promise<boolean>}} PortProbe */
/** @typedef {{getPort:()=>number|Promise<number>,net?:typeof import("node:net"),checkPort?:PortProbe["checkPort"],excluded?:Set<number>,attempts?:number}} PortSearch */
/** @typedef {{clashApi:PortApi,port:unknown,sleep:(ms:number)=>Promise<unknown>,attempts?:number}} PortApply */
class MixedPortRecovery {
    /** @param {PortProbe} options @returns {Promise<boolean>} */
    isTcpPortAvailable({ net, port, host, checkPort }) {
        const normalizedPort = parsePort(port);
        if (normalizedPort === null) return Promise.resolve(false);
        if (checkPort) return Promise.resolve(checkPort(normalizedPort));
        if (!net) return Promise.reject(new Error("TCP port probing requires a network adapter"));
        return new Promise((resolve, reject) => {
            const server = net.createServer();
            /** @param {boolean} value */
            const finish = (value) => {
                server.removeAllListeners();
                resolve(value);
            };
            server.once("error", (error) => {
                if (["EADDRINUSE", "EACCES"].includes(/** @type {NodeJS.ErrnoException} */ (error).code || ""))
                    finish(false);
                else reject(error);
            });
            server.once("listening", () => server.close((error) => (error ? reject(error) : finish(true))));
            server.listen({ port: normalizedPort, host, exclusive: true });
        });
    }

    /** @param {PortSearch} options */
    async findAvailableTcpPort({ getPort, net, checkPort, excluded = new Set(), attempts = 20 }) {
        for (let attempt = 0; attempt < attempts; attempt += 1) {
            const candidate = parsePort(await getPort());
            if (candidate === null || excluded.has(candidate)) continue;
            if (await this.isTcpPortAvailable({ net, port: candidate, checkPort })) return candidate;
            excluded.add(candidate);
        }
        throw new Error("Could not find an available TCP port");
    }

    /** @param {PortApply} options */
    async applyAndVerifyMixedPort({ clashApi, port, sleep, attempts = 5 }) {
        const normalizedPort = parsePort(port);
        if (normalizedPort === null) return false;
        const response = await clashApi.patchConfig({ "mixed-port": normalizedPort }).catch(() => null);
        if (!response || response.status !== 204) return false;
        // Availability checks are inherently racy, so accept the port only after
        // the core itself reports that it activated the requested listener.
        for (let attempt = 0; attempt < attempts; attempt += 1) {
            if (attempt > 0) await sleep(100);
            const config = await clashApi.getConfig({ timeout: 1000 }).catch(() => null);
            if (
                config &&
                config.status === 200 &&
                parsePort(config.data && config.data["mixed-port"]) === normalizedPort
            ) {
                return true;
            }
        }
        return false;
    }

    /** Recheck after disk I/O. A saved value alone cannot prove the listener is still active.
     * @param {PortApi} clashApi
     */
    async readActiveMixedPort(clashApi) {
        const config = await clashApi.getConfig({ timeout: 1000 }).catch(() => null);
        const value = config?.status === 200 ? config.data?.["mixed-port"] : undefined;
        return value === 0 ? 0 : typeof value === "number" ? parsePort(value) : null;
    }

    /** @param {Omit<PortApply,"port"> & {delay?:number}} options */
    async confirmMixedPortConflict({ clashApi, sleep, attempts = 3, delay = 150 }) {
        for (let attempt = 0; attempt < attempts; attempt += 1) {
            if (attempt > 0) await sleep(delay);
            const response = await clashApi.getConfig({ timeout: 1000 }).catch(() => null);
            if (!response || response.status !== 200 || response.data?.["mixed-port"] !== 0) return false;
        }
        return true;
    }

    /** @param {PortSearch & Pick<PortApply,"clashApi"|"sleep">} options */
    async recoverWithRandomPort({ getPort, net, checkPort, clashApi, sleep, attempts = 10 }) {
        const excluded = new Set();
        for (let attempt = 0; attempt < attempts; attempt += 1) {
            const port = await this.findAvailableTcpPort({ getPort, net, checkPort, excluded });
            if (await this.applyAndVerifyMixedPort({ clashApi, port, sleep })) return port;
            excluded.add(port);
        }
        throw new Error("Could not activate an available mixed port");
    }
}

const policy = new MixedPortRecovery();

module.exports = {
    MixedPortRecovery,
    isTcpPortAvailable: policy.isTcpPortAvailable.bind(policy),
    findAvailableTcpPort: policy.findAvailableTcpPort.bind(policy),
    applyAndVerifyMixedPort: policy.applyAndVerifyMixedPort.bind(policy),
    readActiveMixedPort: policy.readActiveMixedPort.bind(policy),
    confirmMixedPortConflict: policy.confirmMixedPortConflict.bind(policy),
    recoverWithRandomPort: policy.recoverWithRandomPort.bind(policy)
};
