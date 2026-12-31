// @ts-check
"use strict";

const { ensureMixinDefaults, validateMixinSettings } = require("./mixin-runtime");
const { parseProfileYaml } = require("../../../shared/core/clash-core/profile-yaml");
/** @typedef {{mixinType?:unknown,mixinText?:unknown,mixinCode?:unknown}} MixinPreferences */
/** @typedef {{yaml:typeof import("yaml"),validateCode:(source:string)=>Promise<unknown>,persist:(patch:Record<string,unknown>)=>Promise<unknown>}} MixinPreparationDependencies */

/** Validates a private draft and durably prepares missing defaults before enable. */
class MixinPreparation {
    /** @param {MixinPreparationDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
    }
    /** @param {MixinPreferences} settings */
    async prepare(settings) {
        const draft = { mixinType: settings.mixinType, mixinText: settings.mixinText, mixinCode: settings.mixinCode };
        ensureMixinDefaults(draft);
        if (Number(draft.mixinType || 0) === 1) {
            if (typeof draft.mixinCode !== "string") throw Error("Invalid JavaScript Mixin configuration");
            await this.dependencies.validateCode(draft.mixinCode);
        } else
            validateMixinSettings(draft, { parseYaml: (source) => parseProfileYaml(this.dependencies.yaml, source) });
        /** @type {Record<string,unknown>} */
        const patch = {};
        if (draft.mixinText !== settings.mixinText) patch.mixinText = draft.mixinText;
        if (draft.mixinCode !== settings.mixinCode) patch.mixinCode = draft.mixinCode;
        // A settings proxy deliberately exposes confirmed values only. Never
        // validate immediately after assigning through its asynchronous setter.
        if (Object.keys(patch).length) await this.dependencies.persist(patch);
        return draft;
    }
}
module.exports = { MixinPreparation };
