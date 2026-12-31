// @ts-check
"use strict";

const {
    isMihomo,
    proxyTypes,
    ruleTypes,
    builtinProxyTargets
} = require("../../../shared/core/clash-core/core-capabilities");
const { conditionKinds, parseRule, legacySourceRule } = require("./rule-syntax");
const { includesAllMembers } = require("./profile-config-reader");
const {
    applyVmessDefaults,
    incompatibleCipher,
    requiresLegacyTls,
    legacyUuidInvalid,
    prepareVmessProviders,
    legacyIgnoredOptions
} = require("./profile-node-policy");
const { profileField, isMrsProvider } = require("../../../shared/core/clash-core/profile-fields");
const { reviewNetwork } = require("./profile-network-policy");

const legacyTypes = new Set(proxyTypes("clash"));
const modernTypes = new Set(proxyTypes("mihomo"));
const legacyRules = new Set(ruleTypes("clash"));
const modernRules = new Set(ruleTypes("mihomo", "linux"));
const legacyTargets = new Set(builtinProxyTargets("clash"));
const modernTargets = new Set(builtinProxyTargets("mihomo").filter((target) => !legacyTargets.has(target)));

/**
 * Review the final payload, including Mixin changes. Diagnostics may include
 * known protocol names, never endpoint names, subscription text or credentials.
 * @param {import("./profile-policy-types").ProfileConfig} config
 * @param {unknown} core
 * @param {string} platform
 * @param {import("../../../shared/core/i18n/language").TranslationClient} labels
 */
function reviewCompatibility(config, core, platform, labels) {
    const network = reviewNetwork(config, core, platform, labels);
    const { warnings, errors } = network;
    config = network.config;
    const groups = Array.isArray(config["proxy-groups"]) ? config["proxy-groups"] : [];
    const nodes = Array.isArray(config.proxies) ? config.proxies : [];
    const branches = Object.values(config["sub-rules"] || {});
    // Legacy Clash ignores unreferenced sub-rules. Its main rules still
    // need to be checked for SUB-RULE and other unsupported types.
    const lines = [config.rules, ...(isMihomo(core) ? branches : [])]
        .filter(Array.isArray)
        .flat()
        .filter((line) => typeof line === "string");
    const rules = new Set(lines.map((line) => line.split(",", 1)[0].trim().toUpperCase()));
    if (nodes.some((node) => incompatibleCipher(node, core))) errors.push(labels.profileCipherUnsupported());
    if (isMihomo(core)) {
        const normalized = applyVmessDefaults(config);
        if (normalized !== config) warnings.push(labels.profileVmessDefaults());
        config = prepareVmessProviders(normalized);
        // Only include-all-proxies (also implied by include-all) synthesizes
        // an empty fallback when no static or provider members are available.
        if (
            !Object.keys(config["proxy-providers"] || {}).length &&
            groups.some((group) => {
                if (
                    profileField(group, "include-all-providers") !== true ||
                    profileField(group, "include-all") ||
                    profileField(group, "include-all-proxies")
                )
                    return false;
                const members = profileField(group, "proxies");
                return !Array.isArray(members) || !members.length;
            })
        )
            errors.push(labels.profileMissingProviders());
        const scriptMode = typeof config.mode === "string" && config.mode.toLowerCase() === "script";
        if (rules.has("SCRIPT") || (scriptMode && (config.script || !config.rules?.length)))
            errors.push(labels.profileScriptUnsupported());
        else if (scriptMode) {
            // A profile with only a stale mode and real routing rules can use
            // those rules. Do not alter the preference or the saved profile.
            config = { ...config, mode: "rule" };
            warnings.push(labels.profileScriptModeAdjusted());
        } else if (config.script) warnings.push(labels.profileScriptInactive());
        if (groups.some((group) => profileField(group, "type") === "relay"))
            errors.push(labels.profileRelayUnsupported());
        if (
            platform !== "linux" &&
            (rules.has("UID") ||
                lines.some((line) => {
                    if (!/\(\s*UID\s*,/i.test(line)) return false;
                    const { type, payload } = parseRule(line);
                    return conditionKinds(type, payload)?.has("UID");
                }))
        )
            errors.push(labels.profileUidLinux());
    } else {
        if (Array.isArray(config.listeners) && config.listeners.length) warnings.push(labels.profileLegacyListeners());
        if (Array.isArray(config.rules)) {
            const converted = [];
            for (const line of config.rules) {
                const rule = typeof line === "string" ? legacySourceRule(line) : line;
                if (rule === null) {
                    errors.push(labels.profileLegacySourceUnsupported());
                    break;
                }
                converted.push(rule);
            }
            const original = config.rules;
            if (converted.length === original.length && converted.some((line, index) => line !== original[index])) {
                config = { ...config, rules: converted };
                warnings.push(labels.profileLegacySourceConverted());
            }
        }
        if (nodes.some(requiresLegacyTls)) errors.push(labels.profileLegacyTls());
        if (nodes.some(legacyUuidInvalid)) errors.push(labels.profileLegacyUuid());
        const ignored = legacyIgnoredOptions(nodes);
        if (ignored.length) warnings.push(labels.profileLegacyOptions({ fields: ignored.join(", ") }));
        const providers = [
            ...Object.values(config["proxy-providers"] || {}),
            ...Object.values(config["rule-providers"] || {})
        ];
        if (providers.some((provider) => isMrsProvider(provider) || profileField(provider, "type") === "inline"))
            errors.push(labels.profileModernProviders());
        const unsupported = [...rules].filter((type) => modernRules.has(type) && !legacyRules.has(type));
        if (unsupported.length) errors.push(labels.profileModernRules({ types: unsupported.join(", ") }));
        if (branches.length && !rules.has("SUB-RULE")) warnings.push(labels.profileLegacySubRules());
        // These are legal user-defined names on Clash. Check only references
        // without a matching local definition.
        const declared = new Set([...groups, ...nodes].map((item) => item?.name));
        const missing = new Set();
        for (const group of groups) {
            if (!Array.isArray(group?.proxies)) continue;
            for (const target of group.proxies)
                if (modernTargets.has(target) && !declared.has(target)) missing.add(target);
        }
        if (Array.isArray(config.rules)) {
            for (const line of config.rules) {
                const { type, proxy } = parseRule(line);
                if (type !== "SUB-RULE" && modernTargets.has(proxy) && !declared.has(proxy)) missing.add(proxy);
            }
        }
        if (missing.size) errors.push(labels.profileModernTargets({ types: [...missing].join(", ") }));
        if (groups.some((group) => group?.name === "GLOBAL")) warnings.push(labels.profileLegacyGlobal());
        const expanded = groups.filter(includesAllMembers);
        const requiresExpansion = expanded.some(
            (group) =>
                !["proxies", "use"].some((key) => {
                    const members = profileField(group, key);
                    return Array.isArray(members) && members.length > 0;
                })
        );
        if (requiresExpansion) errors.push(labels.profileDynamicUnsupported());
        else if (expanded.length) warnings.push(labels.profileLegacyMembers());
        const types = new Set(
            nodes.map((node) => node?.type).filter((type) => type && modernTypes.has(type) && !legacyTypes.has(type))
        );
        if (types.size) errors.push(labels.profileModernNodes({ types: [...types].join(", ") }));
    }
    return { config, warnings, errors };
}

module.exports = { reviewCompatibility };
