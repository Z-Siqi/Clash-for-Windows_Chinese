// @ts-check
"use strict";

const { missingProxyResolvers } = require("../../core/network/mihomo-tun");

/** @typedef {import("./profile-policy-types").Reference} Reference */
/** @typedef {import("./profile-policy-types").ProfileObject} ProfileObject */

/** @param {unknown} source */
function overlayResolver(source) {
    if (typeof source !== "string") return;
    const address = /^(ts|tailscale|et|easytier):\/\/([^/?#]+)/i.exec(source);
    if (!address) return;
    const authority = address[2],
        host = authority.slice(authority.lastIndexOf("@") + 1);
    if (!host) return;
    try {
        return {
            target: decodeURIComponent(host),
            type: /** @type {"tailscale"|"easytier"} */ (/^t/i.test(address[1]) ? "tailscale" : "easytier"),
            prefix: source.slice(0, address[0].length - host.length),
            suffix: source.slice(address[0].length)
        };
    } catch {
        return;
    }
}

/** @param {string} name */
function validResolverName(name) {
    // Go's URL host parser rejects spaces even when percent-encoded.
    return /^[a-zA-Z0-9.!$&'()*+,;=_~\u0080-\uFFFF-]+(?::\d+)?$/.test(name) && !/\s/.test(name);
}

/** @param {ProfileObject|undefined} dns @param {string} target */
function requiresResolver(dns, target) {
    if (!dns) return false;
    /** @param {unknown} value */
    const sole = (value) =>
        Array.isArray(value) && value.length > 0 && value.every((source) => overlayResolver(source)?.target === target);
    return (
        (!!dns.enable && sole(dns.nameserver)) ||
        (sole(dns["proxy-server-nameserver"]) && missingProxyResolvers({ ...dns, "proxy-server-nameserver": [] }))
    );
}

// Mihomo decodes the URL fragment first. The last bare argument names a
// proxy or interface. Keep all other arguments and their original escaping.
/** @param {unknown} source @param {string} path @param {(value:string)=>void} write @param {()=>void} remove @returns {Reference|undefined} */
function serverReference(source, path, write, remove) {
    if (typeof source !== "string") return;
    // Overlay DNS looks up an adapter by the URL host, not the fragment.
    const overlay = overlayResolver(source);
    if (overlay)
        return {
            target: overlay.target,
            path,
            resolver: overlay.type,
            set: (value) => write(overlay.prefix + value + overlay.suffix),
            remove
        };
    const marker = source.indexOf("#");
    if (marker < 0) return;
    const parts = source.slice(marker + 1).split(/(&|%26)/i);
    for (let index = parts.length - 1; index >= 0; index -= 2) {
        let target;
        try {
            target = decodeURIComponent(parts[index]);
        } catch {
            return;
        }
        if (target.includes("=")) continue;
        if (!target || target === "RULES") return;
        const base = source.slice(0, marker);
        return {
            target,
            path,
            syntax: "dns",
            set(value) {
                const updated = [...parts];
                updated[index] = encodeURIComponent(value);
                write(base + "#" + updated.join(""));
            },
            remove() {
                const updated = [...parts];
                updated.splice(index === 0 ? 0 : index - 1, 2);
                write(base + (updated.length ? "#" + updated.join("") : ""));
            }
        };
    }
}

/** @param {ProfileObject|undefined} dns @param {boolean} [legacy] */
function dnsReferences(dns, legacy = false) {
    /** @type {Reference[]} */
    const result = [];
    if (!dns || typeof dns !== "object") return result;
    /** @param {ProfileObject} owner @param {string} key @param {string} path */
    const servers = (owner, key, path) => {
        const values = owner[key];
        if (Array.isArray(values)) {
            for (const [index, value] of values.entries()) {
                const found = serverReference(
                    value,
                    `${path}[${index + 1}]`,
                    (server) => {
                        values[index] = server;
                    },
                    () => {
                        if (values[index] === value) values.splice(index, 1);
                        if (owner !== dns && !values.length) delete owner[key];
                    }
                );
                if (found) result.push(found);
            }
        } else {
            const found = serverReference(
                values,
                path,
                (server) => {
                    owner[key] = server;
                },
                () => {
                    delete owner[key];
                }
            );
            if (found) result.push(found);
        }
    };
    for (const key of [
        "nameserver",
        "fallback",
        "default-nameserver",
        ...(legacy ? [] : ["proxy-server-nameserver", "direct-nameserver"])
    ])
        servers(dns, key, "dns." + key);
    for (const key of ["nameserver-policy", ...(legacy ? [] : ["proxy-server-nameserver-policy"])]) {
        const policy = dns[key];
        if (!policy || typeof policy !== "object" || Array.isArray(policy)) continue;
        for (const name of Object.keys(policy))
            servers(/** @type {ProfileObject} */ (policy), name, `dns.${key}.${name}`);
    }
    return result;
}

module.exports = { dnsReferences, validResolverName, requiresResolver };
