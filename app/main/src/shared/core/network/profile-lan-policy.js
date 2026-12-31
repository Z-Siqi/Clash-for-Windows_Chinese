// @ts-check
"use strict";

const { isIP } = require("./browser-ip");
const { isMihomo } = require("../clash-core/core-capabilities");

const ALLOW = "lan-allowed-ips";
const DENY = "lan-disallowed-ips";

/** @typedef {{[ALLOW]: string[], [DENY]: string[]}} LanLists */
/** @typedef {import("./clash-api").ControllerClient} Client */

/** @param {Record<string,unknown>} config @param {unknown} core */
function lanForProfile(config, core) {
    if (!isMihomo(core) || (config[ALLOW] == null && config[DENY] == null)) return {};
    return { lan: { [ALLOW]: config[ALLOW], [DENY]: config[DENY] } };
}

// Canonicalize IPv6 like the controller, including IPv4-embedded addresses.
/** @param {string} value */
function prefix(value) {
    const [ip, width, extra] = value.split("/");
    const family = /^[a-f\d.:]+$/i.test(ip) && isIP(ip);
    if (
        !family ||
        extra !== undefined ||
        !/^(0|[1-9]\d{0,2})$/.test(width) ||
        Number(width) > (family === 4 ? 32 : 128)
    )
        throw Error("Invalid LAN prefix");
    const address = family === 4 ? ip : new URL(`http://[${ip}]/`).hostname.slice(1, -1);
    return address + "/" + width;
}

/** @param {unknown} list */
function prefixes(list) {
    if (!Array.isArray(list)) throw Error("Invalid LAN policy");
    return list.map((value) => {
        if (typeof value !== "string") throw Error("Invalid LAN prefix");
        return prefix(value);
    });
}

/** @param {Record<string,unknown>} config */
function invalidLanField(config) {
    for (const key of [ALLOW, DENY]) {
        if (config[key] == null) continue;
        try {
            prefixes(config[key]);
        } catch {
            return key;
        }
    }
}

/** @param {string} entry */
function network(entry) {
    const [address, width] = entry.split("/");
    const v6 = address.includes(":");
    const [head, tail] = address.split("::");
    const words = head ? head.split(v6 ? ":" : ".") : [];
    if (tail !== undefined) {
        const rest = tail ? tail.split(":") : [];
        words.push(...Array(8 - words.length - rest.length).fill("0"), ...rest);
    }
    const bits = words
        .map((word) =>
            parseInt(word, v6 ? 16 : 10)
                .toString(2)
                .padStart(v6 ? 16 : 8, "0")
        )
        .join("");
    return (v6 ? "6" : "4") + bits.slice(0, Number(width));
}

/** @param {string[]} entries @param {string[]} limits */
function contained(entries, limits) {
    const networks = new Set(limits.map(network));
    return entries.filter((entry) => {
        const key = network(entry);
        for (let length = 1; length <= key.length; length++) if (networks.has(key.slice(0, length))) return true;
        return false;
    });
}

/** @param {LanLists} base @param {Record<string,unknown>} request */
function restrict(base, request) {
    const allowed = request[ALLOW] == null ? base[ALLOW] : prefixes(request[ALLOW]);
    const denied = request[DENY] == null ? [] : prefixes(request[DENY]);
    // Subscriptions can narrow a local allow-list and extend exclusions.
    const intersection = new Set([...contained(allowed, base[ALLOW]), ...contained(base[ALLOW], allowed)]);
    const exclusions = new Set([...base[DENY], ...denied]);
    if (!intersection.size) {
        exclusions.add("0.0.0.0/0");
        exclusions.add("::/0");
    }
    return { [ALLOW]: [...intersection], [DENY]: [...exclusions] };
}

/** @param {LanLists} left @param {LanLists} right */
function equal(left, right) {
    return left[ALLOW].join() === right[ALLOW].join() && left[DENY].join() === right[DENY].join();
}

// Part of the host's serialized PUT. Never use force=true: it would also
// rebind the user's mixed port and allow a profile to enable LAN access.
class ProfileLanPolicy {
    /** @type {WeakMap<Client,{base:LanLists,applied:LanLists}>} */
    #owned = new WeakMap();

    /** @param {Client} client @param {unknown} requested @param {() => boolean} current */
    async reconcile(client, requested, current) {
        const prior = this.#owned.get(client);
        if (!prior && !requested) return;
        const options = { timeout: 5000 };
        const read = async () => {
            if (!current()) throw Error("Controller changed");
            const { status, data } = await client.get("/configs", options);
            if (status !== 200 || !current()) throw Error("LAN policy unavailable");
            if (!Object.hasOwn(data, ALLOW) || !Object.hasOwn(data, DENY)) return;
            return { [ALLOW]: prefixes(data[ALLOW] ?? []), [DENY]: prefixes(data[DENY] ?? []) };
        };
        const live = await read();
        if (!live) {
            this.#owned.delete(client);
            if (requested) throw Error("LAN policy unsupported");
            return;
        }
        // A restart or external change ends ownership of the old lists.
        const base = prior && equal(prior.applied, live) ? prior.base : live;
        const target = requested ? restrict(base, /** @type {Record<string,unknown>} */ (requested)) : base;
        if (!equal(target, live)) {
            if (!current()) throw Error("Controller changed");
            const response = await client.patch("/configs", target, options);
            const actual = await read();
            if (response.status !== 204 || !actual || !equal(target, actual)) throw Error("LAN policy unconfirmed");
        }
        if (equal(base, target)) this.#owned.delete(client);
        else this.#owned.set(client, { base, applied: target });
    }
}

module.exports = { ProfileLanPolicy, lanForProfile, invalidLanField };
