// @ts-check
"use strict";

const { isMihomo } = require("../../../shared/core/clash-core/core-capabilities");
const { missingProxyResolvers, validFakeIpRule } = require("../../core/network/mihomo-tun");
const { dnsReferences } = require("./dns-references");
/** @typedef {import("./profile-policy-types").ProfileConfig} ProfileConfig */

/** @param {ProfileConfig} config */
function ignoredNetworkOptions({ dns, tun }) {
    const ignored = [];
    for (const [prefix, section, keys] of /** @type {const} */ ([
        [
            "tun",
            tun,
            [
                "strict-route",
                "auto-redirect",
                "route-address",
                "route-exclude-address",
                "route-address-set",
                "route-exclude-address-set"
            ]
        ],
        [
            "dns",
            dns,
            [
                "respect-rules",
                "proxy-server-nameserver",
                "proxy-server-nameserver-policy",
                "direct-nameserver",
                "direct-nameserver-follow-policy"
            ]
        ]
    ])) {
        if (!section?.enable) continue;
        for (const key of keys) {
            const value = section[key];
            if (value && (typeof value !== "object" || Object.keys(value).length)) ignored.push(prefix + "." + key);
        }
    }
    if (dns?.enable && ["rule", "whitelist"].includes(String(dns["fake-ip-filter-mode"]).toLowerCase()))
        ignored.push("dns.fake-ip-filter-mode");
    return ignored;
}

/** @param {ProfileConfig} config @param {unknown} core @param {string} platform
 * @param {import("../../../shared/core/i18n/language").TranslationClient} labels */
function reviewNetwork(config, core, platform, labels) {
    const { dns, tun } = config;
    const warnings = [],
        errors = [];
    if (
        dns?.enable &&
        ((Array.isArray(dns.nameserver) && !dns.nameserver.length) || (!isMihomo(core) && dns.nameserver == null))
    )
        errors.push(labels.tunNameserverRequired());
    if (isMihomo(core)) {
        if (missingProxyResolvers(dns)) errors.push(labels.tunResolversRequired());
        const providers = config["rule-providers"] || {};
        if (
            dns &&
            String(dns["enhanced-mode"]).toLowerCase() === "fake-ip" &&
            String(dns["fake-ip-filter-mode"]).toLowerCase() === "rule"
        ) {
            const rules = dns["fake-ip-filter"];
            if (!Array.isArray(rules) || !rules.every((rule) => validFakeIpRule(rule, providers)))
                errors.push(labels.tunFilterRuleInvalid());
        }
        // The Linux redirect listener resolves sets only at start, after the
        // core accepts the config. Validate before touching the running TUN.
        if (platform === "linux" && tun?.enable === true && tun["auto-redirect"] === true) {
            if (tun["auto-route"] !== true) errors.push(labels.autoRedirectNeedsAutoRoute());
            const references = [tun["route-address-set"], tun["route-exclude-address-set"]]
                .filter(Array.isArray)
                .flat();
            if (
                references.some(
                    (name) =>
                        typeof name !== "string" ||
                        !Object.hasOwn(providers, name) ||
                        String(providers[name]?.behavior).toLowerCase() !== "ipcidr"
                )
            )
                errors.push(labels.tunRouteSetInvalid());
        }
    } else {
        const ignored = ignoredNetworkOptions(config);
        if (dnsReferences(dns, true).some((reference) => reference.resolver))
            errors.push(labels.profileOverlayRequiresMihomo());
        if (ignored.length) warnings.push(labels.profileLegacyNetwork({ fields: ignored.join(", ") }));
        const policy = dns?.["nameserver-policy"];
        if (policy && typeof policy === "object" && !Array.isArray(policy)) {
            const entries = Object.entries(policy);
            const lists = entries.map(([, value]) => value).filter(Array.isArray);
            // Clash expects a scalar per domain. Never pick one resolver out
            // of a list with several possible choices.
            if (lists.some((list) => list.length !== 1 || typeof list[0] !== "string" || !list[0].trim()))
                errors.push(labels.profileLegacyDnsPolicy());
            else if (lists.length) {
                const single = Object.fromEntries(
                    entries.map(([key, value]) => [key, Array.isArray(value) ? value[0] : value])
                );
                config = { ...config, dns: { ...dns, "nameserver-policy": single } };
                warnings.push(labels.profileLegacyDnsSingle());
            }
        }
    }
    return { config, warnings, errors };
}

module.exports = { reviewNetwork };
