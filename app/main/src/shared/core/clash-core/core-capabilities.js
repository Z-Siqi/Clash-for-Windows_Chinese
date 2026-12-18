// @ts-check
"use strict";

const { CORE_TYPES, normalizeCoreType } = require("./core-selection");

const ROUTING_MODES = Object.freeze(["global", "rule", "direct", "script"]);

class CoreCapabilities {
    /** @param {unknown} coreType */
    supportsScriptMode(coreType) {
        return normalizeCoreType(coreType) === CORE_TYPES.CLASH;
    }

    /** @param {unknown} coreType */
    builtinProxyTargets(coreType) {
        return normalizeCoreType(coreType) === CORE_TYPES.CLASH
            ? ["DIRECT", "REJECT", "GLOBAL"]
            : ["DIRECT", "REJECT", "REJECT-DROP", "PASS", "COMPATIBLE", "GLOBAL"];
    }

    /** @param {unknown} coreType */
    supportsAnyTls(coreType) {
        return normalizeCoreType(coreType) !== CORE_TYPES.CLASH;
    }

    /** @param {unknown} coreType @param {string} mode */
    isRoutingModeSupported(coreType, mode) {
        return ROUTING_MODES.includes(mode) && (mode !== "script" || this.supportsScriptMode(coreType));
    }

    /** @param {unknown} coreType @param {string} mode */
    normalizeRoutingMode(coreType, mode) {
        return mode === "script" && !this.supportsScriptMode(coreType) ? "rule" : mode;
    }
}

const policy = new CoreCapabilities();

module.exports = {
    CoreCapabilities,
    ROUTING_MODES,
    supportsScriptMode: policy.supportsScriptMode.bind(policy),
    builtinProxyTargets: policy.builtinProxyTargets.bind(policy),
    supportsAnyTls: policy.supportsAnyTls.bind(policy),
    isRoutingModeSupported: policy.isRoutingModeSupported.bind(policy),
    normalizeRoutingMode: policy.normalizeRoutingMode.bind(policy)
};
