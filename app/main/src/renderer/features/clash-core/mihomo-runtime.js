// @ts-check
"use strict";

const { isRuleIdentity } = require("../../../shared/core/network/clash-api-contract");
/** @typedef {Pick<import("../../core/native/clash-api-client").ClashApiClient,"getVersion"|"getConfig"|"patchConfig"|"getRules"|"setRuleDisabled"|"getGroups"|"flushDnsCache"|"flushFakeIpCache"|"updateGeoDatabases">} RuntimeApi */
/** @typedef {import("../../../shared/core/network/clash-api-contract").RuleIdentity & {disabled:boolean|null,hits:number,misses:number,hitAt:number|null,missAt:number|null}} LiveRule */
/** @typedef {import("../../core/native/core-stream-client").CoreStreamClient["openStream"]} OpenStream */
/** @typedef {Record<string,unknown>} Fields */
const PROCESS_MODES = ["strict", "always", "off"];
const LIVE_FLAGS = ["sniffing", "tcp-concurrent"];
const RUNTIME_FIELDS = [
    ...LIVE_FLAGS,
    "find-process-mode",
    "unified-delay",
    "inbound-tfo",
    "inbound-mptcp",
    "disable-keep-alive",
    "keep-alive-idle",
    "keep-alive-interval",
    "etag-support",
    "geodata-mode",
    "geodata-loader",
    "geosite-matcher",
    "geo-auto-update",
    "geo-update-interval",
    "tun.enable",
    "tun.stack",
    "tun.auto-route",
    "tun.auto-redirect",
    "tun.strict-route"
];

/** @param {unknown} value @returns {Fields} */
function object(value) {
    return value && typeof value === "object" && !Array.isArray(value) ? /** @type {Fields} */ (value) : {};
}

/** @param {Fields} config @param {string} key */
function readField(config, key) {
    const value = key.startsWith("tun.") ? object(config.tun)[key.slice(4)] : config[key];
    if (typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) return value;
    if (typeof value === "string" && /^[\w-]{1,50}$/.test(value)) return value;
    return null;
}

/** @param {unknown} value */
function sourceHost(value) {
    if (typeof value === "string") {
        try {
            const url = new URL(value);
            if (["https:", "http:"].includes(url.protocol)) return url.host;
        } catch {
            // Never echo invalid source URLs, paths or access tokens.
        }
    }
    return "";
}

/** @param {Fields} config */
function geoSources(config) {
    const geox = object(config["geox-url"]);
    return [
        config["geodata-mode"] === true ? ["GeoIP (DAT)", "geo-ip"] : ["GeoIP (MMDB)", "mmdb"],
        ["GeoSite", "geo-site"],
        ["ASN", "asn"]
    ].map(([name, key]) => ({ name, url: typeof geox[key] === "string" ? geox[key] : "" }));
}

/** @param {Fields} config @param {Fields} profile @param {unknown} groups */
function runtimeSnapshot(config, profile, groups) {
    const fields = RUNTIME_FIELDS.map((key) => ({
        key,
        value: readField(config, key),
        submitted: key === "sniffing" ? readField(object(profile.sniffer), "enable") : readField(profile, key)
    })).filter((field) => field.value !== null || field.submitted !== null);
    const sources = geoSources(config).map(({ name, url }) => ({ name, host: sourceHost(url) }));
    return {
        fields,
        sources,
        groups: Array.isArray(groups) ? groups.length : null,
        hidden: Array.isArray(groups) ? groups.filter((group) => group?.hidden === true).length : 0
    };
}

/** @param {unknown} value */
function count(value) {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

/** @param {unknown} value */
function lastEvent(value) {
    if (typeof value !== "string" || value.startsWith("0001-")) return null;
    const timestamp = Date.parse(value);
    return Number.isFinite(timestamp) && timestamp > 0 ? timestamp : null;
}

/** @param {unknown} value @returns {LiveRule[]} */
function liveRules(value) {
    if (!Array.isArray(value)) throw Error("Rules unavailable");
    const rules = [];
    for (const row of value) {
        if (!isRuleIdentity(row)) continue;
        const { index, type, payload, proxy } = row;
        const extra = object(object(row).extra);
        rules.push({
            index,
            type,
            payload,
            proxy,
            disabled: typeof extra.disabled === "boolean" ? extra.disabled : null,
            hits: count(extra.hitCount),
            misses: count(extra.missCount),
            hitAt: lastEvent(extra.hitAt),
            missAt: lastEvent(extra.missAt)
        });
    }
    return rules;
}

/** @param {number} status */
function accepted(status) {
    if (status !== 204) throw Error("Runtime operation unconfirmed");
}

/** Owns one dialog's lifetime. No settings or profile writes happen here. */
class MihomoRuntime {
    #abort = new AbortController();
    #snifferReady = false;
    /** @type {ReturnType<OpenStream>|undefined} */
    #memory;
    /** @type {WeakMap<object,ReturnType<typeof geoSources>>} */
    #sources = new WeakMap();
    /** @param {RuntimeApi} api */
    constructor(api) {
        this.api = api;
    }
    retire() {
        this.#abort.abort();
        this.#memory?.terminate();
        this.#memory = undefined;
        this.#sources = new WeakMap();
    }
    /** @param {OpenStream|undefined} open @param {(bytes:number|null)=>void} update */
    watchMemory(open, update) {
        if (!open || this.#memory || this.retired) return;
        const stream = open("memory");
        this.#memory = stream;
        const reset = () => {
            if (!this.retired) update(null);
        };
        stream.on("error", reset);
        stream.on("close", reset);
        stream.on("message", (payload) => {
            if (this.retired) return;
            try {
                const bytes = object(JSON.parse(payload)).inuse;
                // Mihomo starts each subscription with a zero sample.
                update(typeof bytes === "number" && Number.isSafeInteger(bytes) && bytes > 0 ? bytes : null);
            } catch {
                reset();
            }
        });
    }
    get retired() {
        return this.#abort.signal.aborted;
    }
    get options() {
        if (this.retired) throw Error("Runtime dialog closed");
        return { signal: this.#abort.signal, timeout: 10000 };
    }
    /** @param {Fields} profile */
    async load(profile) {
        const version = await this.api.getVersion(this.options);
        if (version.status !== 200 || version.data?.meta !== true) throw Error("Mihomo required");
        const [config, groups] = await Promise.all([
            this.api.getConfig(this.options),
            this.api.getGroups(this.options).catch(() => null)
        ]);
        if (config.status !== 200) throw Error("Configuration unavailable");
        // A disabled dispatcher acknowledges PATCH but does nothing. A
        // previously enabled one can still be resumed after a live pause.
        this.#snifferReady ||= config.data.sniffing === true || object(profile.sniffer).enable === true;
        const snapshot = Object.freeze({
            ...runtimeSnapshot(config.data, profile, groups?.status === 200 ? groups.data.proxies : null),
            snifferReady: this.#snifferReady
        });
        // Keep full sources out of Vue state, including credentials and paths.
        this.#sources.set(snapshot, geoSources(config.data));
        return snapshot;
    }
    /** @param {string} key @param {unknown} value */
    async patch(key, value) {
        if (key === "sniffing" && !this.#snifferReady) throw Error("The profile must enable the sniffer");
        if (
            !(LIVE_FLAGS.includes(key) && typeof value === "boolean") &&
            !(key === "find-process-mode" && typeof value === "string" && PROCESS_MODES.includes(value))
        )
            throw Error("Unsupported live setting");
        accepted((await this.api.patchConfig({ [key]: value }, this.options)).status);
    }
    async rules() {
        const result = await this.api.getRules(this.options);
        if (result.status !== 200) throw Error("Rules unavailable");
        return liveRules(result.data.rules);
    }
    /** @param {LiveRule} rule */
    async toggle(rule) {
        if (rule.disabled === null) throw Error("Read-only rule");
        const response = await this.api.setRuleDisabled(rule, !rule.disabled, this.options);
        if (response.status !== 409) accepted(response.status);
        const rules = await this.rules();
        const current = rules.find((row) => row.index === rule.index);
        const matched =
            response.status === 204 &&
            current?.type === rule.type &&
            current.payload === rule.payload &&
            current.proxy === rule.proxy &&
            current.disabled === !rule.disabled;
        return { rules, matched };
    }
    /** @param {"dns"|"fakeip"} cache */
    async flush(cache) {
        const result =
            cache === "dns"
                ? await this.api.flushDnsCache(this.options)
                : await this.api.flushFakeIpCache(this.options);
        accepted(result.status);
    }
    /** @param {ReturnType<typeof runtimeSnapshot>} previous */
    async updateGeo(previous) {
        // Even a different path on the same host needs a fresh decision.
        const approved = this.#sources.get(previous);
        if (!approved) return false;
        const latest = await this.load({});
        const current = this.#sources.get(latest);
        if (
            !current ||
            current.some(
                (source, index) => source.url !== approved[index]?.url || source.name !== approved[index]?.name
            )
        )
            return false;
        accepted((await this.api.updateGeoDatabases({ ...this.options, timeout: 120000 })).status);
        return true;
    }
}

module.exports = { MihomoRuntime, runtimeSnapshot, liveRules, PROCESS_MODES, LIVE_FLAGS };
