// @ts-check
"use strict";

const { execAsync } = require("../../../shared/core/process/commands");

/** @typedef {import('./network-change-monitor').NetworkAddresses} NetworkAddresses */
/** @typedef {{platform?:string,exec?:(command:string,options:object,callback:(error:unknown,stdout:string)=>void)=>unknown,networkInterfaces:()=>NetworkAddresses,isIP?:(value:string)=>number,isIPv4?:(value:string)=>boolean}} NetworkInterfaceDependencies */
/** Owns route selection for the platform's fixed native route query. */
class NetworkInterfaces {
    /** @param {NetworkInterfaceDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
    }
    list() {
        const { networkInterfaces } = this.dependencies;
        const result = [];
        for (const [name, addresses] of Object.entries(networkInterfaces())) {
            for (const address of addresses || []) {
                if (!address.internal && address.family !== "IPv6") {
                    result.push({ name, address: address.address });
                }
            }
        }
        return result;
    }

    async detectDefault() {
        const { platform, exec, networkInterfaces, isIP, isIPv4 } = this.dependencies;
        if (platform === "darwin" && exec && isIPv4) {
            const routes = String(await execAsync({ exec }, "netstat -nr | grep default "))
                .toString()
                .split("\n")
                .map((line) => line.trim().split(/\s+/))
                .filter((columns) => columns.length === 4 && isIPv4(columns[1]));
            const interfaces = networkInterfaces();
            for (const route of routes) {
                if (Object.hasOwn(interfaces, route[3])) return route[3];
            }
            return Object.hasOwn(interfaces, "en0") ? "en0" : null;
        }

        if (platform === "win32" && exec && isIP) {
            const routes = String(await execAsync({ exec }, "route print 0.0.0.0 mask 0.0.0.0"))
                .toString()
                .split("\n")
                .map((line) => line.trim().split(/\s+/))
                .filter(
                    (columns) =>
                        columns.length === 5 &&
                        columns.slice(0, 4).every(isIP) &&
                        Number.isFinite(Number.parseInt(columns[4], 10))
                )
                .sort((left, right) => Number.parseInt(left[4], 10) - Number.parseInt(right[4], 10));
            const interfaces = { ...networkInterfaces() };
            delete interfaces["cfw-tap"];
            for (const route of routes) {
                const localAddress = route[3];
                for (const [name, addresses] of Object.entries(interfaces)) {
                    if ((addresses || []).some((address) => address.address === localAddress)) return name;
                }
            }
            if (Object.hasOwn(interfaces, "以太网")) return "以太网";
            if (Object.hasOwn(interfaces, "WLAN")) return "WLAN";
        }

        return null;
    }
}
/** @param {NetworkInterfaceDependencies} dependencies */
function listNetworkInterfaces(dependencies) {
    return new NetworkInterfaces(dependencies).list();
}
/** @param {NetworkInterfaceDependencies} dependencies */
function detectDefaultInterface(dependencies) {
    return new NetworkInterfaces(dependencies).detectDefault();
}
module.exports = { NetworkInterfaces, detectDefaultInterface, listNetworkInterfaces };
