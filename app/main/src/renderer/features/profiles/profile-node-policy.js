// @ts-check
"use strict";

const { isMihomo } = require("../../../shared/core/clash-core/core-capabilities");
const { profileField } = require("../../../shared/core/clash-core/profile-fields");
/** @typedef {import("./profile-policy-types").ProfileConfig} ProfileConfig */
/** @typedef {import("./profile-policy-types").ProfileObject} ProfileObject */

// Mihomo looks up exact keys before checking case-insensitive spellings.
// Legacy Clash reads only the canonical spellings.
/** @param {ProfileObject} node @param {"alterId"|"cipher"} key */
function optionKeys(node, key) {
    const folded = key.toLowerCase();
    return Object.keys(node).filter((name) => name !== key && name.toLowerCase() === folded);
}

/** @param {ProfileObject} node @param {"alterId"|"cipher"} key */
function vmessValue(node, key) {
    if (Object.hasOwn(node, key)) return node[key];
    const alternative = optionKeys(node, key)[0];
    return alternative ? node[alternative] : undefined;
}

/** @param {ProfileObject} node @param {unknown} core */
function vmessFormValues(node, core) {
    const modern = isMihomo(core);
    const alter = modern ? vmessValue(vmessDefaults(node), "alterId") : node.alterId;
    const cipher = modern ? vmessValue(node, "cipher") : node.cipher;
    return {
        proxyAlterid: typeof alter === "string" || typeof alter === "number" ? alter : 0,
        proxyChipher: typeof cipher === "string" && cipher ? cipher.toLowerCase() : "auto"
    };
}

/** @param {ProfileObject} node @param {"alterId"|"cipher"} key @param {unknown} value */
function setVmessOption(node, key, value) {
    for (const alternative of optionKeys(node, key)) delete node[alternative];
    if (key === "alterId") delete node["alter-id"];
    node[key] = value;
}

// Legacy Clash accepts omitted VMess defaults. Mihomo requires both keys
// even when no legacy alter IDs are in use. Keep the stored document intact.
/** @template {ProfileObject} T @param {T} node */
function vmessDefaults(node) {
    if (node?.type !== "vmess") return node;
    const count = vmessValue(node, "alterId");
    const alter = count == null || count === "";
    const security = vmessValue(node, "cipher");
    const cipher = security == null || security === "";
    if (!alter && !cipher) return node;
    const fallback = node["alter-id"];
    return {
        ...node,
        ...(alter ? { alterId: fallback === "" ? 0 : (fallback ?? 0) } : {}),
        ...(cipher ? { cipher: "auto" } : {})
    };
}

/** @param {ProfileConfig} config */
function applyVmessDefaults(config) {
    let result = config;
    for (const [index, node] of (Array.isArray(config.proxies) ? config.proxies : []).entries()) {
        const normalized = vmessDefaults(node);
        if (normalized === node) continue;
        if (result === config) result = { ...config, proxies: [...(config.proxies || [])] };
        if (result.proxies) result.proxies[index] = normalized;
    }
    const providers = config["proxy-providers"];
    for (const [name, provider] of Object.entries(providers || {})) {
        if (!Array.isArray(provider?.payload)) continue;
        const payload = provider.payload.map(vmessDefaults);
        const original = provider.payload;
        if (payload.every((node, index) => node === original[index])) continue;
        if (result["proxy-providers"] === providers) result = { ...result, "proxy-providers": { ...providers } };
        if (result["proxy-providers"]) result["proxy-providers"][name] = { ...provider, payload };
    }
    return result;
}

// File and HTTP providers are parsed and refreshed by Mihomo itself. Use
// its per-node overrides after the user's transforms, without reading local
// files, taking over downloads or rewriting the cache. The decoder also
// accepts case variants of alterId and cipher.
const VMESS_DEFAULTS = [
    '(select(.type == "vmess" and (to_entries | any_c((.key | downcase) == "alterid" and .value != null and .value != "") | not)) | .alterId) = ((.alter-id | select(. != "")) // 0)',
    '(select(.type == "vmess" and (to_entries | any_c((.key | downcase) == "cipher" and .value != null and .value != "") | not)) | .cipher) = "auto"'
];

/** @param {ProfileConfig} config */
function prepareVmessProviders(config) {
    const providers = config["proxy-providers"];
    if (!providers) return config;
    let prepared = providers;
    for (const [name, provider] of Object.entries(providers)) {
        const type = profileField(provider, "type");
        if (type !== "http" && type !== "file") continue;
        const override = profileField(provider, "override");
        if (override != null && (typeof override !== "object" || Array.isArray(override))) continue;
        const expressions = profileField(override, "override-expr") ?? [];
        if (
            !Array.isArray(expressions) ||
            VMESS_DEFAULTS.every((expr, index) => expressions.at(index - VMESS_DEFAULTS.length) === expr)
        )
            continue;
        if (prepared === providers) prepared = { ...providers };
        prepared[name] = {
            ...provider,
            override: { ...override, "override-expr": [...expressions, ...VMESS_DEFAULTS] }
        };
    }
    return prepared === providers ? config : { ...config, "proxy-providers": prepared };
}

/** @param {ProfileObject} node @param {unknown} core */
function incompatibleCipher(node, core) {
    if (typeof node?.cipher !== "string") return false;
    const cipher = node.cipher.toLowerCase();
    if (node.type === "vmess") return !isMihomo(core) && cipher === "aes-128-cfb";
    if (node.type !== "ss") return false;
    return isMihomo(core) ? cipher === "dummy" : ["none", "chacha20"].includes(cipher) || cipher.startsWith("2022-");
}

/** @param {ProfileObject} node */
function requiresLegacyTls(node) {
    return (
        (node?.type === "vmess" || node?.type === "vless") &&
        (node.network === "h2" || node.network === "grpc") &&
        !node.tls
    );
}

/** @param {ProfileObject} node */
function legacyUuidInvalid(node) {
    if ((node?.type !== "vmess" && node?.type !== "vless") || typeof node.uuid !== "string") return false;
    // The legacy parser accepts compact and canonical UUIDs, not Mihomo's
    // custom identifiers. Leave other wrapped UUID spellings to the core.
    if (node.uuid.startsWith("{") || /^urn:uuid:/i.test(node.uuid)) return false;
    return !/^(?:[a-f\d]{32}|[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12})$/i.test(node.uuid);
}

/** @param {ProfileObject[]} nodes */
function legacyIgnoredOptions(nodes) {
    const names = new Set();
    for (const node of nodes) {
        if (!node) continue;
        if (node.type === "vmess") {
            for (const key of [...optionKeys(node, "alterId"), ...optionKeys(node, "cipher")]) names.add(key);
            if (Object.hasOwn(node, "alter-id")) names.add("alter-id");
        }
        for (const key of ["dialer-proxy", "reality-opts", "xhttp-opts", "ech-opts", "mkcp-opts", "mekya-opts"])
            if (node[key]) names.add(key);
        if (node.type === "vless" && node.encryption && node.encryption !== "none") names.add("encryption");
        if (node.type === "wireguard" && Array.isArray(node.peers) && node.peers.length) names.add("peers");
        if (node.smux && typeof node.smux === "object" && "enabled" in node.smux && node.smux.enabled)
            names.add("smux");
    }
    return [...names];
}

module.exports = {
    vmessFormValues,
    setVmessOption,
    applyVmessDefaults,
    prepareVmessProviders,
    incompatibleCipher,
    requiresLegacyTls,
    legacyUuidInvalid,
    legacyIgnoredOptions
};
