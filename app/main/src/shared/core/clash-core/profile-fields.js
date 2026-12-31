// @ts-check
"use strict";

// JavaScript Mixins and unexpanded YAML can both supply merge keys. Explicit
// values win, followed by earlier entries in a merge sequence.
/** @param {unknown} mapping @param {string} key @returns {unknown} */
function profileField(mapping, key) {
    const pending = [mapping];
    const seen = new Set();
    while (pending.length) {
        const value = pending.pop();
        if (!value || typeof value !== "object" || seen.has(value)) continue;
        seen.add(value);
        const fields = /** @type {Record<string, unknown>} */ (value);
        if (Object.hasOwn(fields, key)) return fields[key];
        const merged = fields["<<"];
        if (Array.isArray(merged)) {
            for (let index = merged.length - 1; index >= 0; --index) pending.push(merged[index]);
        } else if (merged) pending.push(merged);
    }
}

/** @param {unknown} definition */
function isMrsProvider(definition) {
    const format = profileField(definition, "format");
    return typeof format === "string" && format.trim().toLowerCase() === "mrs";
}

/** @typedef {Pick<import("../runtime/browser-path").BrowserPath,"resolve"|"sep">} ProviderPath */
/** @param {ProviderPath|undefined} path @param {string|undefined} home @param {string} file */
function providerPathKey(path, home, file) {
    if (!path) return file;
    const resolved = path.resolve(home || "", file);
    return path.sep === "\\" ? resolved.toLowerCase() : resolved;
}

// The same cache can also appear as a File provider under a different name.
/** @param {unknown} definitions @param {(file:string)=>string} resolve */
function mrsProviderPaths(definitions, resolve) {
    /** @type {Set<string>} */
    const paths = new Set();
    if (definitions && typeof definitions === "object") {
        for (const definition of Object.values(definitions)) {
            if (!isMrsProvider(definition)) continue;
            const file = profileField(definition, "path");
            if (typeof file === "string") paths.add(resolve(file));
        }
    }
    return paths;
}

module.exports = { profileField, isMrsProvider, mrsProviderPaths, providerPathKey };
