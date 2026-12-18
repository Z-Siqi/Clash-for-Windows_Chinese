// @ts-check
"use strict";

/** @typedef {import("./profile-policy-types").ProfileConfig} ProfileConfig */
/** @typedef {{mixinType?:number,mixinText?:string,mixinCode?:string}} PreparationSettings */
/** @typedef {{name?:string,url?:string}} PreparationProfile */
/** @typedef {{source:string,profile:PreparationProfile,settings:PreparationSettings,tunConfig?:ProfileConfig|null,mixinEnabled?:boolean}} PreparationInput */
/** @typedef {{yaml:typeof import("yaml"),hash:(value:string)=>string,mixinHelpers?:unknown,compileMixin?:(code:string)=>{parse:(payload:MixinPayload,helpers:unknown)=>unknown},runMixin?:(payload:MixinPayload)=>Promise<unknown>|unknown}} PreparationDependencies */
/** @typedef {{content:ProfileConfig,url:string,name?:string}} MixinPayload */

const { isTapDns } = require("../../../shared/core/network/legacy-tap-policy");

/** Owns profile parsing, local Mixin authorization and provider-path preparation. */
class ProfilePreparation {
    #dependencies;
    /** @param {PreparationDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }

    /** @param {ProfileConfig} config */
    static normalizeLegacyDnsFilters(config) {
        const filters = config.dns?.["fake-ip-filter"];
        const legacyFilter = " *.n.n.srv.nintendo.net";
        if (!Array.isArray(filters) || !filters.includes(legacyFilter)) return config;
        // Older General templates included this space. Mihomo rejects it; repair
        // the applied payload without rewriting the user's saved Mixin or profile.
        return {
            ...config,
            dns: {
                ...config.dns,
                "fake-ip-filter": filters.map((value) => (value === legacyFilter ? value.slice(1) : value))
            }
        };
    }

    /** @param {ProfileConfig} config @param {(value:string)=>string} hash */
    static secureProviderPaths(config, hash) {
        /** @type {import("./profile-policy-types").Provider[]} */
        const providers = [];
        /** @type {{path:unknown,securePath:string}[]} */
        const redirects = [];
        for (const [key, kind] of [
            ["proxy-providers", "proxy"],
            ["rule-providers", "rule"]
        ]) {
            for (const provider of Object.values(config[key] || {})) {
                providers.push(provider);
                const inherited = provider["<<"];
                const effective = { ...(inherited && typeof inherited === "object" ? inherited : {}), ...provider };
                if (effective.type === "http") {
                    if (typeof effective.url !== "string") throw new TypeError("HTTP provider URL must be a string");
                    const securePath = `./providers/${kind}/${hash(effective.url)}.yaml`;
                    redirects.push({ path: provider.path, securePath });
                    provider.path = securePath;
                }
            }
        }
        for (const provider of providers) {
            const inherited = provider["<<"];
            if ({ ...(inherited && typeof inherited === "object" ? inherited : {}), ...provider }.type === "file") {
                const redirect = redirects.find((item) => item.path === provider.path);
                if (redirect) provider.path = redirect.securePath;
            }
        }
        return providers.length > 0;
    }

    /** @param {PreparationInput} input */
    async prepare({ source, profile, settings, tunConfig, mixinEnabled }) {
        const { yaml, compileMixin, mixinHelpers, hash, runMixin } = this.#dependencies;
        const parsed = /** @type {unknown} */ (yaml.parse(source, { prettyErrors: true, strict: false }));
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            throw Object.assign(new Error("this profile could not be parsed!"), { code: "CFW_PROFILE_NOT_MAPPING" });
        }
        let config = /** @type {ProfileConfig} */ (parsed);
        // This local Mixin authorization marker must never be inherited from a profile.
        if (Object.hasOwn(config, "cfw-tap")) {
            config = { ...config };
            delete config["cfw-tap"];
        }
        let tapAuthorized = false;
        if (tunConfig) config = { ...config, ...tunConfig };
        if (mixinEnabled) {
            if (Number(settings.mixinType || 0) === 0 && settings.mixinText) {
                // Preserve the legacy policy: an invalid optional YAML mixin is ignored.
                try {
                    const mixin = /** @type {{dns?:ProfileConfig["dns"]} & ProfileConfig} */ (
                        yaml.parse(settings.mixinText).mixin
                    );
                    tapAuthorized =
                        !!mixin?.dns &&
                        Object.hasOwn(mixin.dns, "enable") &&
                        Object.hasOwn(mixin.dns, "listen") &&
                        isTapDns(mixin.dns);
                    config = { ...config, ...mixin };
                } catch (_error) {
                    /* An invalid optional YAML mixin leaves the original profile configuration intact. */
                }
            } else if (Number(settings.mixinType) === 1 && settings.mixinCode) {
                const payload = { content: config, url: profile.url || "", name: profile.name };
                const result = runMixin
                    ? await runMixin(payload)
                    : await compileMixin?.(settings.mixinCode).parse(payload, mixinHelpers);
                if (!result || typeof result !== "object" || Array.isArray(result)) {
                    throw Object.assign(new Error("Mixin must return a configuration object"), {
                        code: "CFW_MIXIN_NOT_MAPPING"
                    });
                }
                config = /** @type {ProfileConfig} */ (result);
                // JavaScript may pass through subscription DNS unchanged. Require explicit consent.
                tapAuthorized =
                    !!config && Object.hasOwn(config, "cfw-tap") && config["cfw-tap"] === true && isTapDns(config.dns);
            }
        }
        if (!config || typeof config !== "object" || Array.isArray(config)) {
            throw Object.assign(new Error("Mixin must return a configuration object"), {
                code: "CFW_MIXIN_NOT_MAPPING"
            });
        }
        if (Object.hasOwn(config, "cfw-tap")) {
            config = { ...config };
            delete config["cfw-tap"];
        }
        config = ProfilePreparation.normalizeLegacyDnsFilters(config);
        const hasProviders = ProfilePreparation.secureProviderPaths(config, hash);
        return { config, hasProviders, tapAuthorized };
    }
}

/** @param {PreparationInput} input @param {PreparationDependencies} dependencies */
async function prepareProfile(input, dependencies) {
    return new ProfilePreparation(dependencies).prepare(input);
}
module.exports = {
    ProfilePreparation,
    prepareProfile,
    secureProviderPaths: ProfilePreparation.secureProviderPaths,
    normalizeLegacyDnsFilters: ProfilePreparation.normalizeLegacyDnsFilters
};
