// @ts-check
"use strict";

/** @typedef {{mixin?: boolean, tun?: boolean, system?: boolean}} SsidOptions */
/** @typedef {{yaml: {parse: (source: string) => unknown}}} SsidStrategyDependencies */
/** @param {unknown} value @returns {value is Record<string, unknown>} */
function mapping(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

class SsidStrategyPolicy {
    /** @param {SsidStrategyDependencies} dependencies */
    constructor({ yaml }) {
        this.yaml = yaml;
    }
    /** @param {string | null | undefined} source @returns {Record<string, SsidOptions>} */
    parse(source) {
        if (source == null || !source.trim()) return {};
        const document = this.yaml.parse(source);
        if (!mapping(document) || !mapping(document.strategy)) return {};
        return Object.fromEntries(
            Object.entries(document.strategy)
                .filter(([, value]) => mapping(value))
                .map(([ssid, value]) => {
                    /** @type {SsidOptions} */
                    const options = {};
                    if (mapping(value)) {
                        if (typeof value.mixin === "boolean") options.mixin = value.mixin;
                        if (typeof value.tun === "boolean") options.tun = value.tun;
                        if (typeof value.system === "boolean") options.system = value.system;
                    }
                    return [ssid, options];
                })
        );
    }
}
module.exports = { SsidStrategyPolicy };
