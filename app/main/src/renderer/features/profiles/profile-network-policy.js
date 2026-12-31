// @ts-check
"use strict";

const { isMihomo } = require("../../../shared/core/clash-core/core-capabilities");
const { invalidLanField } = require("../../../shared/core/network/profile-lan-policy");
const { missingProxyResolvers, validFakeIpRule, validFakeRange } = require("../../core/network/mihomo-tun");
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
                "device",
                "mtu",
                "include-interface",
                "exclude-interface",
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
                "cache-algorithm",
                "cache-max-size",
                "fake-ip-range6",
                "prefer-h3",
                "use-system-hosts",
                "ipv6-timeout",
                "fallback-lazy-query",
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
        const invalidLan = invalidLanField(config);
        if (invalidLan) errors.push(labels.invalidProfileOption({ field: invalidLan }));
        if (missingProxyResolvers(dns)) errors.push(labels.tunResolversRequired());
        if (dns?.enable && String(dns["enhanced-mode"]).toLowerCase() === "fake-ip") {
            const ipv4 = dns["fake-ip-range"],
                ipv6 = dns["fake-ip-range6"];
            if (
                (typeof ipv4 === "string" && ipv4 && !validFakeRange(ipv4, 4)) ||
                (typeof ipv6 === "string" && ipv6 && !validFakeRange(ipv6, 6))
            )
                errors.push(labels.tunFakeRangeInvalid());
        }
        if (
            tun?.enable &&
            Array.isArray(tun["include-interface"]) &&
            tun["include-interface"].length &&
            Array.isArray(tun["exclude-interface"]) &&
            tun["exclude-interface"].length
        )
            errors.push(labels.tunInterfacesConflict());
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
        for (const key of [
            "lan-allowed-ips",
            "lan-disallowed-ips",
            "geox-url",
            "geo-update-interval",
            "geodata-loader",
            "geosite-matcher"
        ])
            if (config[key] != null) ignored.push(key);
        for (const key of ["geo-auto-update", "geodata-mode"]) if (config[key]) ignored.push(key);
        if (config.sniffer && typeof config.sniffer === "object" && "enable" in config.sniffer && config.sniffer.enable)
            ignored.push("sniffer");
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
