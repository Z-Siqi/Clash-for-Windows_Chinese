// @ts-check
"use strict";

/** @param {unknown} value @returns {value is Record<string,unknown>} */
function mapping(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}
/** @param {unknown} value */
function stringList(value) {
    return Array.isArray(value) && value.every((item) => typeof item === "string");
}
// The reference editor traverses these fields. Preserve the document unchanged
// and reject malformed structures before they can be saved over the source.
/** @param {Record<string,unknown>} document @returns {import("./profile-policy-types").ProfileConfig} */
function profileConfig(document) {
    for (const kind of ["proxies", "proxy-groups"]) {
        const entries = document[kind];
        if (entries === undefined) continue;
        if (
            !Array.isArray(entries) ||
            !entries.every(
                (item) =>
                    mapping(item) &&
                    typeof item.name === "string" &&
                    (item.type === undefined || typeof item.type === "string") &&
                    (item.proxies === undefined || stringList(item.proxies)) &&
                    (item.use === undefined || stringList(item.use)) &&
                    (item["dialer-proxy"] === undefined || typeof item["dialer-proxy"] === "string")
            )
        )
            throw new Error(`Invalid profile section: ${kind}`);
    }
    if (document.rules !== undefined && !stringList(document.rules)) throw new Error("Invalid profile rules");
    const sub = document["sub-rules"];
    if (sub !== undefined && (!mapping(sub) || !Object.values(sub).every(stringList)))
        throw new Error("Invalid profile sub-rules");
    for (const kind of ["proxy-providers", "rule-providers"]) {
        const entries = document[kind];
        if (
            entries !== undefined &&
            (!mapping(entries) ||
                !Object.values(entries).every(
                    (item) => mapping(item) && (item.override === undefined || mapping(item.override))
                ))
        )
            throw new Error(`Invalid profile section: ${kind}`);
    }
    for (const kind of ["listeners", "tunnels"]) {
        const entries = document[kind];
        if (entries !== undefined && (!Array.isArray(entries) || !entries.every(mapping)))
            throw new Error(`Invalid profile section: ${kind}`);
    }
    return /** @type {import("./profile-policy-types").ProfileConfig} */ (document);
}
module.exports = { profileConfig };
