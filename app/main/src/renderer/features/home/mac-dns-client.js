// @ts-check
"use strict";

/** @typedef {{runMacCommand: (argumentsList: string[]) => Promise<{success: boolean, output: string}>, net: {isIP: (address: string) => number | boolean}}} MacDnsDependencies */

class MacDnsClient {
    /** @param {MacDnsDependencies} dependencies */
    constructor({ runMacCommand, net }) {
        this.runMacCommand = runMacCommand;
        this.net = net;
    }
    /** @param {string[]} addresses */
    async set(addresses) {
        const result = await this.runMacCommand(["-dns", addresses.length ? addresses.join(",") : "reset"]);
        return result.success;
    }
    async get() {
        const result = await this.runMacCommand(["-dns", "query"]);
        const match = result.success ? /.+?=(.+?);/.exec(result.output) : null;
        return match ? match[1].split(",").filter((address) => this.net.isIP(address)) : [];
    }
}

/** @param {MacDnsDependencies} dependencies */
function createMacDnsHelpers(dependencies) {
    const client = new MacDnsClient(dependencies);
    return { setDns: (/** @type {string[]} */ addresses) => client.set(addresses), getDns: () => client.get() };
}

module.exports = { MacDnsClient, createMacDnsHelpers };
