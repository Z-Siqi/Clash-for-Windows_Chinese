// @ts-check
"use strict";

const { createHash } = require("node:crypto");
const { clientIdentity } = require("../../../shared/features/router/dhcp-policy");
/** @typedef {{localAddress:string,rangeFrom:string,rangeTo:string,netmask:string,defaultRouter:string,primaryDns:string,broadAddress:string,secondlyDns:string}} DhcpConfiguration */
/** @typedef {{kind:'raw'|'sha256',value:string}} DhcpIdentity */
/** @typedef {{isIPv4:(value:string)=>boolean,networkInterfaces:()=>Record<string,{internal:boolean,address:string}[]|undefined>}} DhcpPolicyDependencies */

/** Validates a local subnet and keeps client identity namespaces disjoint. */
class DhcpConfigurationPolicy {
    /** @param {DhcpPolicyDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
    }
    /** @param {unknown} value @returns {Record<string,unknown>} */
    static record(value) {
        return value && typeof value === "object" && !Array.isArray(value)
            ? /** @type {Record<string,unknown>} */ (value)
            : {};
    }
    /** @param {unknown} client @returns {DhcpIdentity|undefined} */
    static identity(client) {
        /** @type {unknown} */
        const value = clientIdentity(DhcpConfigurationPolicy.record(client));
        if (typeof value !== "string") return;
        return value.length <= 128
            ? { kind: "raw", value }
            : { kind: "sha256", value: createHash("sha256").update("cfw-dhcp-client\0").update(value).digest("hex") };
    }
    /** @param {string} address */
    #number(address) {
        return address.split(".").reduce((result, part) => (result * 256 + Number(part)) >>> 0, 0);
    }
    /** @param {unknown} input @returns {DhcpConfiguration} */
    configuration(input) {
        const config = DhcpConfigurationPolicy.record(input),
            { isIPv4, networkInterfaces } = this.dependencies;
        const fields = [
            "localAddress",
            "rangeFrom",
            "rangeTo",
            "netmask",
            "defaultRouter",
            "primaryDns",
            "broadAddress"
        ];
        if (
            fields.some((key) => typeof config[key] !== "string" || !isIPv4(config[key])) ||
            typeof config.secondlyDns !== "string" ||
            (config.secondlyDns !== "" && !isIPv4(config.secondlyDns))
        )
            throw Error("Invalid DHCP configuration");
        const value = /** @type {DhcpConfiguration} */ (config);
        if (
            !Object.values(networkInterfaces())
                .flat()
                .some((item) => item && !item.internal && item.address === value.localAddress)
        )
            throw Error("DHCP interface is unavailable");
        const mask = this.#number(value.netmask),
            inverse = ~mask >>> 0;
        if (!inverse || inverse > 0x7fffffff || (inverse & (inverse + 1)) !== 0)
            throw Error("Invalid DHCP subnet mask");
        const local = this.#number(value.localAddress),
            subnet = (local & mask) >>> 0,
            broadcast = (subnet | inverse) >>> 0;
        const from = this.#number(value.rangeFrom),
            to = this.#number(value.rangeTo);
        if (
            from <= subnet ||
            to >= broadcast ||
            from > to ||
            (from & mask) >>> 0 !== subnet ||
            (to & mask) >>> 0 !== subnet ||
            (local >= from && local <= to) ||
            this.#number(value.broadAddress) !== broadcast ||
            (this.#number(value.defaultRouter) & mask) >>> 0 !== subnet
        )
            throw Error("Invalid DHCP address range");
        return { ...value };
    }
}

/** Owns one bounded routing selection, retaining full identity hashes separately. */
class DhcpRoutingPolicy {
    #raw;
    #tokens;
    dns;
    /** @param {Record<string,unknown>} request @param {(address:string)=>boolean} isIPv4 */
    constructor(request, isIPv4) {
        const raw = this.#addresses(request.hijackAddresses || [], 2048),
            tokens = this.#addresses(request.hijackIdentityTokens || [], 2048);
        if (tokens.some((value) => !/^[a-f0-9]{64}$/.test(value)) || raw.length + tokens.length > 2048)
            throw Error("Invalid DHCP policy");
        this.#raw = new Set(raw);
        this.#tokens = new Set(tokens);
        this.dns = this.#addresses(request.hijackDns || [], 2).filter(isIPv4);
    }
    /** @param {unknown} value @param {number} limit @returns {string[]} */
    #addresses(value, limit) {
        if (
            !Array.isArray(value) ||
            value.length > limit ||
            value.some((item) => typeof item !== "string" || item.length > 128)
        )
            throw Error("Invalid DHCP policy");
        return [...new Set(/** @type {string[]} */ (value))];
    }
    /** @param {unknown} client */
    hijacks(client) {
        const identity = DhcpConfigurationPolicy.identity(client);
        return Boolean(identity && (identity.kind === "raw" ? this.#raw : this.#tokens).has(identity.value));
    }
}

/** Projects bounded packet metadata and current/recent leases without exposing encoded IDs. */
class DhcpClientLedger {
    /** @type {Map<string,string>} */
    #clients = new Map();
    /** @type {Map<string,string>} */
    #leaseOwners = new Map();
    /** @type {Map<string,string>} */
    #currentKeys = new Map();
    /** @param {(address:string)=>boolean} isIPv4 */
    constructor(isIPv4) {
        this.isIPv4 = isIPv4;
    }
    /** @param {unknown} input */
    message(input) {
        const client = DhcpConfigurationPolicy.record(input),
            mac = client.chaddr;
        if (typeof mac !== "string" || mac.length > 128 || (!this.#clients.has(mac) && this.#clients.size >= 2048))
            return;
        const options = DhcpConfigurationPolicy.record(client.options);
        // dhcp 1.x keys option 61 by its complete encoded value; the UI uses MACs.
        const identity =
            typeof options[61] === "string"
                ? `client-id:${Buffer.from(options[61]).toString("base64url")}`
                : mac.replace(/:/g, "-").toUpperCase();
        const key =
            typeof client.giaddr === "string" && client.giaddr !== "0.0.0.0"
                ? `relay:${client.giaddr}:${identity}`
                : identity;
        this.#currentKeys.set(mac, key);
        this.#leaseOwners.set(key, mac);
        if (this.#leaseOwners.size > 4096) {
            const current = new Set(this.#currentKeys.values());
            for (const previous of this.#leaseOwners.keys())
                if (!current.has(previous)) {
                    this.#leaseOwners.delete(previous);
                    break;
                }
        }
        /** @type {Record<string,string>} */
        const displayed = {};
        for (const key of [12, 61]) if (typeof options[key] === "string") displayed[key] = options[key].slice(0, 128);
        const value = { chaddr: mac, options: displayed, policyIdentity: DhcpConfigurationPolicy.identity(client) };
        const projection = JSON.stringify(value);
        if (this.#clients.get(mac) === projection) return;
        this.#clients.set(mac, projection);
        return value;
    }
    /** @param {unknown} input */
    bound(input) {
        const value = DhcpConfigurationPolicy.record(input);
        /** @type {Record<string,{address:string}>} */
        const result = {};
        let count = 0;
        for (const [mac, key] of this.#currentKeys) {
            const lease = DhcpConfigurationPolicy.record(value[key]);
            if (
                this.#leaseOwners.get(key) === mac &&
                Object.hasOwn(value, key) &&
                typeof lease.address === "string" &&
                this.isIPv4(lease.address)
            ) {
                Object.defineProperty(result, mac, { enumerable: true, value: { address: lease.address } });
                count++;
            }
        }
        for (const [key, input] of Object.entries(value).slice(0, 2048)) {
            if (count >= 2048) break;
            const mac = this.#leaseOwners.get(key) || (!/^(?:client-id:|relay:)/.test(key) ? key : null),
                lease = DhcpConfigurationPolicy.record(input);
            if (
                mac &&
                mac.length <= 128 &&
                !Object.hasOwn(result, mac) &&
                typeof lease.address === "string" &&
                this.isIPv4(lease.address)
            ) {
                Object.defineProperty(result, mac, { enumerable: true, value: { address: lease.address } });
                count++;
            }
        }
        return result;
    }
}
module.exports = { DhcpConfigurationPolicy, DhcpRoutingPolicy, DhcpClientLedger };
