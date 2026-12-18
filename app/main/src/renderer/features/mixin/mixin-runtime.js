// @ts-check
"use strict";

const { DEFAULT_YAML_MIXIN, DEFAULT_CODE_MIXIN } = require("../../../shared/core/config/mixin-defaults");

/** @typedef {import("./mixin-preparation").MixinPreferences} MixinPreferences */
/** @typedef {{parseYaml:(text:string)=>unknown,compileCode?: (text:string)=>unknown}} MixinValidator */
class MixinSettingsPolicy {
    /** @param {MixinPreferences} settings */
    static ensureDefaults(settings) {
        const type = Number(settings.mixinType || 0);
        if (type === 0 && !String(settings.mixinText || "").trim()) {
            settings.mixinText = DEFAULT_YAML_MIXIN;
        }
        if (type === 1 && !String(settings.mixinCode || "").trim()) {
            settings.mixinCode = DEFAULT_CODE_MIXIN;
        }
        return settings;
    }

    /** @param {MixinPreferences} settings @param {MixinValidator} dependencies */
    static validate(settings, { parseYaml, compileCode }) {
        const type = Number(settings.mixinType || 0);
        if (type === 0) {
            const parsed = parseYaml(String(settings.mixinText ?? ""));
            if (
                !parsed ||
                typeof parsed !== "object" ||
                !("mixin" in parsed) ||
                !parsed.mixin ||
                typeof parsed.mixin !== "object" ||
                Array.isArray(parsed.mixin)
            ) {
                throw new Error("YAML mixin must contain a 'mixin' object");
            }
            return true;
        }
        if (type === 1) {
            if (typeof settings.mixinCode !== "string") throw Error("Invalid JavaScript Mixin configuration");
            if (compileCode) {
                const compiled = compileCode(settings.mixinCode);
                if (
                    !compiled ||
                    typeof compiled !== "object" ||
                    !("parse" in compiled) ||
                    typeof compiled.parse !== "function"
                ) {
                    throw new Error("JavaScript mixin must export a parse function");
                }
                return true;
            }
            Function("module", "exports", settings.mixinCode);
            if (!/module\.exports\.parse\s*=/.test(settings.mixinCode)) {
                throw new Error("JavaScript mixin must export a parse function");
            }
            return true;
        }
        throw new Error(`Unsupported mixin type: ${type}`);
    }
}
/** @param {MixinPreferences} settings */
function ensureMixinDefaults(settings) {
    return MixinSettingsPolicy.ensureDefaults(settings);
}
/** @param {MixinPreferences} settings @param {MixinValidator} dependencies */
function validateMixinSettings(settings, dependencies) {
    return MixinSettingsPolicy.validate(settings, dependencies);
}
module.exports = {
    MixinSettingsPolicy,
    DEFAULT_YAML_MIXIN,
    DEFAULT_CODE_MIXIN,
    ensureMixinDefaults,
    validateMixinSettings
};
