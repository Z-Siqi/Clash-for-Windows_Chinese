// @ts-check
"use strict";

const { isIPv4 } = require("../../../shared/core/network/browser-ip");
/** @typedef {{ip:string,subnet:string,gateway:string}} TapAddresses */

/** Owns the validated TAP address defaults used by native adapter operations. */
class TapAddressPolicy {
    /** @param {Partial<TapAddresses>|null} [value] */
    constructor(value = {}) {
        this.ip = value?.ip || "10.0.0.1";
        this.subnet = value?.subnet || "255.255.255.0";
        this.gateway = value?.gateway || "10.0.0.0";
        if (![this.ip, this.subnet, this.gateway].every(isIPv4)) throw Error("TAP addresses must be IPv4 literals");
    }
    network() {
        const mask = this.subnet.split(".");
        return this.ip
            .split(".")
            .map((part, index) => Number(part) & Number(mask[index]))
            .join(".");
    }
}

/** Counts only active IPv4 routes on the configured TAP interface. */
class TapRoutePolicy {
    /** @param {TapAddresses} addresses */
    constructor(addresses) {
        this.addresses = new TapAddressPolicy(addresses);
    }
    /** @param {unknown} output */
    read(output) {
        // Persistent routes have four columns. The active on-link gateway is localized.
        const routes = String(output)
            .split(/\r?\n/)
            .map((line) => line.trim().split(/\s+/))
            .filter(
                (fields) =>
                    fields.length === 5 &&
                    isIPv4(fields[0]) &&
                    isIPv4(fields[1]) &&
                    isIPv4(fields[3]) &&
                    /^\d+$/.test(fields[4])
            );
        const { ip, subnet, gateway } = this.addresses,
            network = this.addresses.network();
        return {
            connected: routes.some((fields) => fields[0] === network && fields[1] === subnet && fields[3] === ip),
            defaultRoute: routes.some(
                (fields) =>
                    fields[0] === "0.0.0.0" && fields[1] === "0.0.0.0" && fields[2] === gateway && fields[3] === ip
            )
        };
    }
}
/** @param {unknown} output @param {TapAddresses} addresses */
function tapRouteState(output, addresses) {
    return new TapRoutePolicy(addresses).read(output);
}
module.exports = { tapRouteState, TapAddressPolicy, TapRoutePolicy };
