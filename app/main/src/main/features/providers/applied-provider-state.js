// @ts-check
"use strict";

/** Tracks provider definitions from the last accepted controller configuration. */
class AppliedProviderState {
    #parse;
    /** @type {Record<string,unknown>} */
    #providers = {};
    /** @param {(source:string)=>unknown} parse */
    constructor(parse) {
        this.#parse = parse;
    }
    /** @param {string} source */
    publish(source) {
        this.#providers = {};
        try {
            const payload = this.#parse(source);
            if (!payload || typeof payload !== "object") return;
            const fields = /** @type {Record<string,unknown>} */ (payload);
            for (const kind of ["proxy-providers", "rule-providers"]) this.#providers[kind] = fields[kind] || {};
        } catch (_error) {
            /* Invalid or path-based configurations cannot grant provider file access. */
        }
    }
    get() {
        return this.#providers;
    }
}
module.exports = { AppliedProviderState };
