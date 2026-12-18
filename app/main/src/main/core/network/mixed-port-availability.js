// @ts-check
"use strict";

const { parsePort } = require("../../../shared/core/network/tcp-port");
/** @typedef {{net:Pick<typeof import('node:net'),'isIP'|'createServer'>,dgram:Pick<typeof import('node:dgram'),'createSocket'>,permissionMayDiffer?:boolean}} MixedPortDependencies */

/** Mirrors the cores' bind scope without resolving custom hostnames separately. */
class MixedPortBindPolicy {
    /** @param {(address:string)=>number} isIP */
    constructor(isIP) {
        this.isIP = isIP;
    }
    /** @param {Record<string,unknown>} config */
    host(config) {
        if (!config["allow-lan"]) return "127.0.0.1";
        const address = config["bind-address"] || "*";
        if (typeof address !== "string") return null;
        // Both packaged cores use a dual-stack Go listener for IPv4 wildcards.
        if (["*", "0.0.0.0", "[::]"].includes(address)) return "::";
        if (address === "localhost") return "127.0.0.1";
        if (this.isIP(address) === 4) return address;
        if (address.startsWith("[") && address.endsWith("]") && this.isIP(address.slice(1, -1)) === 6)
            return address.slice(1, -1);
        return null;
    }
}

/** Owns temporary TCP/UDP probes and conservative privileged-bind outcomes. */
class MixedPortAvailability {
    #dependencies;
    #policy;
    /** @param {MixedPortDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
        this.#policy = new MixedPortBindPolicy(dependencies.net.isIP);
    }
    /** @param {unknown} error */
    #code(error) {
        return error && typeof error === "object" && "code" in error && typeof error.code === "string"
            ? error.code
            : "";
    }
    /** @param {unknown} value @param {Record<string,unknown>} config @returns {Promise<boolean|null>} */
    async check(value, config) {
        const port = parsePort(value);
        if (port === null) return false;
        const host = this.#policy.host(config);
        if (host === null) return null;
        try {
            return await this.#probe(host, port);
        } catch (initial) {
            let error = initial;
            if (host === "::" && ["EAFNOSUPPORT", "EADDRNOTAVAIL", "EPROTONOSUPPORT"].includes(this.#code(error))) {
                try {
                    return await this.#probe("0.0.0.0", port);
                } catch (fallback) {
                    error = fallback;
                }
            }
            // The service may be allowed to bind a privileged port that the GUI cannot.
            if (this.#code(error) === "EACCES" && this.#dependencies.permissionMayDiffer) return null;
            if (["EADDRINUSE", "EACCES"].includes(this.#code(error))) return false;
            throw error;
        }
    }
    /** @param {string} address @param {number} port */
    async #probe(address, port) {
        const { net, dgram } = this.#dependencies,
            tcp = net.createServer();
        /** @type {import('node:dgram').Socket|undefined} */
        let udp;
        try {
            await new Promise((resolve, reject) => {
                tcp.once("error", reject);
                tcp.listen({ host: address, port, exclusive: true, ipv6Only: false }, () => resolve(undefined));
            });
            udp = dgram.createSocket({
                type: net.isIP(address) === 6 ? "udp6" : "udp4",
                reuseAddr: false,
                ipv6Only: false
            });
            const socket = udp;
            await new Promise((resolve, reject) => {
                socket.once("error", reject);
                socket.bind({ address, port, exclusive: true }, () => resolve(undefined));
            });
            return true;
        } finally {
            // Hold both protocols through the check and release only these sockets.
            await Promise.all([this.#close(tcp), this.#close(udp)]);
        }
    }
    /** @param {import('node:net').Server|import('node:dgram').Socket|undefined} socket @returns {Promise<void>} */
    #close(socket) {
        if (!socket) return Promise.resolve();
        return new Promise((resolve) => {
            try {
                socket.close(() => resolve());
            } catch (_error) {
                resolve(); /* A failed bind has no active listener to release. */
            }
        });
    }
}
/** @param {Record<string,unknown>} config @param {(address:string)=>number} isIP */
function mixedPortHost(config, isIP) {
    return new MixedPortBindPolicy(isIP).host(config);
}
/** @param {MixedPortDependencies & {port:unknown,config:Record<string,unknown>}} dependencies */
function isMixedPortAvailable(dependencies) {
    return new MixedPortAvailability(dependencies).check(dependencies.port, dependencies.config);
}
module.exports = { isMixedPortAvailable, mixedPortHost, MixedPortAvailability, MixedPortBindPolicy };
