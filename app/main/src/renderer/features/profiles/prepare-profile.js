// @ts-check
"use strict";

const { parseProfileYaml } = require("../../../shared/core/clash-core/profile-yaml");
/** @typedef {import("./profile-policy-types").ProfileConfig} ProfileConfig */
/** @typedef {{mixinType?:number,mixinText?:string,mixinCode?:string}} PreparationSettings */
/** @typedef {{name?:string,url?:string}} PreparationProfile */
/** @typedef {{source:string,profile:PreparationProfile,settings:PreparationSettings,tunConfig?:ProfileConfig|null,mixinEnabled?:boolean}} PreparationInput */
/** @typedef {{path?:import("../../../shared/core/clash-core/profile-fields").ProviderPath,clashPath?:string}} ProviderPaths */
/** @typedef {ProviderPaths & {yaml:typeof import("yaml"),hash:(value:string)=>string,mixinHelpers?:unknown,compileMixin?:(code:string)=>{parse:(payload:MixinPayload,helpers:unknown)=>unknown},runMixin?:(payload:MixinPayload)=>Promise<unknown>|unknown}} PreparationDependencies */
/** @typedef {{content:ProfileConfig,url:string,name?:string}} MixinPayload */

const { isTapDns } = require("../../../shared/core/network/legacy-tap-policy");
const { profileField, providerPathKey } = require("../../../shared/core/clash-core/profile-fields");

/** @param {ProfileConfig} profile @param {ProfileConfig} effective */
function replacedNetworkFields(profile, effective) {
    const changed = [];
    for (const [section, keys] of /** @type {const} */ ([
        [
            "tun",
            [
                "stack",
                "strict-route",
                "auto-route",
                "auto-redirect",
                "route-address",
                "route-exclude-address",
                "route-address-set",
                "route-exclude-address-set"
            ]
        ],
        [
            "dns",
            [
                "respect-rules",
                "proxy-server-nameserver",
                "proxy-server-nameserver-policy",
                "direct-nameserver",
                "direct-nameserver-follow-policy",
                "fake-ip-filter-mode",
                "enhanced-mode"
            ]
        ]
    ])) {
        if (!profile[section] || profile[section] === effective[section]) continue;
        for (const key of keys) {
            const prior = profile[section]?.[key],
                final = effective[section]?.[key];
            if (prior === undefined || prior === final) continue;
            if (
                Array.isArray(prior) &&
                Array.isArray(final) &&
                prior.length === final.length &&
                prior.every((entry, index) => entry === final[index])
            )
                continue;
            changed.push(section + "." + key);
        }
    }
    return changed;
}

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

    /** @param {ProfileConfig} config @param {(value:string)=>string} hash @param {ProviderPaths} [paths] */
    static secureProviderPaths(config, hash, { path, clashPath } = {}) {
        const collections = /** @type {const} */ ([
            ["proxy-providers", "proxy"],
            ["rule-providers", "rule"]
        ]);
        /** @type {Map<string,Map<string,string>>} */
        const redirects = new Map();
        let hasProviders = false;
        // Copy provider definitions before rewriting. YAML aliases may refer
        // to the same mapping from templates or a different provider kind.
        for (const [key, kind] of collections) {
            const entries = config[key];
            if (!entries || !Object.keys(entries).length) continue;
            hasProviders = true;
            const prepared = (config[key] = { ...entries });
            for (const [name, provider] of Object.entries(entries)) {
                if (profileField(provider, "type") !== "http") continue;
                const url = profileField(provider, "url");
                if (typeof url !== "string") throw new TypeError("HTTP provider URL must be a string");
                const securePath = `./providers/${kind}/${hash(url)}.yaml`;
                const file = profileField(provider, "path");
                if (typeof file === "string" && file) {
                    const id = providerPathKey(path, clashPath, file);
                    const caches = redirects.get(id) || new Map();
                    if (!caches.has(kind)) caches.set(kind, securePath);
                    redirects.set(id, caches);
                }
                prepared[name] = { ...provider, path: securePath };
            }
        }
        for (const [key, kind] of collections) {
            const entries = config[key];
            if (!entries) continue;
            for (const [name, provider] of Object.entries(entries)) {
                if (profileField(provider, "type") !== "file") continue;
                const file = profileField(provider, "path");
                if (typeof file !== "string" || !file) continue;
                const caches = redirects.get(providerPathKey(path, clashPath, file));
                // Prefer the matching kind when proxy and rule sources reuse a path.
                const target = caches?.get(kind) ?? caches?.values().next().value;
                if (target) entries[name] = { ...provider, path: target };
            }
        }
        return hasProviders;
    }

    /** @param {PreparationInput} input */
    async prepare({ source, profile, settings, tunConfig, mixinEnabled }) {
        const { yaml, compileMixin, mixinHelpers, hash, runMixin } = this.#dependencies;
        const parsed = /** @type {unknown} */ (parseProfileYaml(yaml, source, { prettyErrors: true, strict: false }));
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
                        parseProfileYaml(yaml, settings.mixinText).mixin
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
        const hasProviders = ProfilePreparation.secureProviderPaths(config, hash, this.#dependencies);
        const replaced = replacedNetworkFields(/** @type {ProfileConfig} */ (parsed), config);
        return { config, hasProviders, tapAuthorized, ...(replaced.length ? { replaced } : {}) };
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
