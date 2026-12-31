// @ts-check
"use strict";

const { isIP } = require("../../../shared/core/network/browser-ip");

/** @param {unknown} value */
function parseHijack(value) {
    if (typeof value !== "string") return;
    const endpoint = value.trim().replace(/^(?:tcp|udp):\/\//i, "");
    const bracket = /^\[([a-f\d:.]+)\](?::(\d+))?$/i.exec(endpoint);
    const plain = /^([a-z\d.]+)(?::(\d+))?$/i.exec(endpoint);
    const host = bracket?.[1] ?? plain?.[1] ?? endpoint;
    const port = bracket?.[2] ?? plain?.[2];
    if (port !== undefined && (!/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535)) return;
    if (host === "any" || host === "0.0.0.0") return { address: "8.8.8.8", port };
    if (!/^[a-f\d:.]+$/i.test(host)) return;
    const family = isIP(host);
    if (family === 4 && !bracket) return { address: host, port };
    if (family === 6) {
        const address = new URL("http://[" + host + "]/").hostname.slice(1, -1);
        if (address !== "::") return { address, port };
    }
}

// The host DNS services use port 53. Older profiles also contain bare IPs.
/** @param {unknown} [hijacks] @param {boolean} [ipv4Only] */
function dnsHijackAddresses(hijacks, ipv4Only = false) {
    const addresses = new Set();
    for (const value of Array.isArray(hijacks) ? hijacks : []) {
        const parsed = parseHijack(value);
        if (!parsed || (parsed.port !== undefined && Number(parsed.port) !== 53)) continue;
        if (!ipv4Only || isIP(parsed.address) === 4) addresses.add(parsed.address);
    }
    return /** @type {string[]} */ ([...addresses]);
}

module.exports = { dnsHijackAddresses };
