// @ts-check
"use strict";

const { profileField } = require("../../../shared/core/clash-core/profile-fields");
const GROUP_TYPES = ["url-test", "fallback", "select", "load-balance", "relay"];

/** @param {unknown} group */
function includesAllMembers(group) {
    return ["include-all", "include-all-proxies", "include-all-providers"].some((key) => !!profileField(group, key));
}

// Explicit members are only one of several inputs to a Mihomo group. An
// unavailable provider or an empty filtered result can become nonempty later.
/** @param {import("./profile-policy-types").ProxyGroup} group */
function hasDynamicMembers(group) {
    const use = profileField(group, "use");
    return (use != null && (!Array.isArray(use) || use.length > 0)) || includesAllMembers(group);
}

/** @param {import("./profile-policy-types").ProxyGroup} group */
function emptyStaticGroup(group) {
    if (!GROUP_TYPES.includes(group?.type || "") || hasDynamicMembers(group)) return false;
    const members = profileField(group, "proxies");
    return members == null || (Array.isArray(members) && !members.length);
}

/** @param {unknown} value @returns {value is Record<string,unknown>} */
function mapping(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}
/** @param {unknown} value */
function stringList(value) {
    return Array.isArray(value) && value.every((item) => typeof item === "string");
}
/** @param {unknown} value */
function tunnel(value) {
    if (mapping(value)) return true;
    if (typeof value !== "string") return false;
    const parts = value.split(",").map((field) => field.trim());
    return (
        (parts.length === 3 || parts.length === 4) &&
        parts[0].split("/").every((net) => net === "tcp" || net === "udp") &&
        parts[1].includes(":") &&
        parts[2].includes(":")
    );
}
// The reference editor traverses these fields. Preserve the document unchanged
// and reject malformed structures before they can be saved over the source.
/** @param {Record<string,unknown>} document @returns {import("./profile-policy-types").ProfileConfig} */
function profileConfig(document) {
    for (const kind of ["proxies", "proxy-groups"]) {
        const entries = document[kind];
        // Both cores treat an empty YAML section (e.g. "proxies:") as omitted.
        if (entries == null) continue;
        if (
            !Array.isArray(entries) ||
            !entries.every(
                (item) =>
                    mapping(item) &&
                    typeof item.name === "string" &&
                    (item.type === undefined || typeof item.type === "string") &&
                    (item.proxies == null || stringList(item.proxies)) &&
                    (item.use == null || stringList(item.use)) &&
                    (item["dialer-proxy"] === undefined || typeof item["dialer-proxy"] === "string")
            )
        )
            throw new Error(`Invalid profile section: ${kind}`);
    }
    if (document.rules != null && !stringList(document.rules)) throw new Error("Invalid profile rules");
    const sub = document["sub-rules"];
    if (sub != null) {
        if (!mapping(sub)) throw new Error("Invalid profile sub-rules");
        for (const [name, rules] of Object.entries(sub)) {
            if (rules === null) sub[name] = [];
            else if (!stringList(rules)) throw new Error("Invalid profile sub-rules");
        }
    }
    for (const kind of ["proxy-providers", "rule-providers"]) {
        const entries = document[kind];
        if (
            entries != null &&
            (!mapping(entries) ||
                !Object.values(entries).every(
                    (item) => mapping(item) && (item.override == null || mapping(item.override))
                ))
        )
            throw new Error(`Invalid profile section: ${kind}`);
    }
    for (const kind of ["listeners", "tunnels"]) {
        const entries = document[kind];
        if (entries != null && (!Array.isArray(entries) || !entries.every(kind === "tunnels" ? tunnel : mapping)))
            throw new Error(`Invalid profile section: ${kind}`);
    }
    return /** @type {import("./profile-policy-types").ProfileConfig} */ (document);
}
module.exports = { profileConfig, hasDynamicMembers, includesAllMembers, emptyStaticGroup, GROUP_TYPES };
