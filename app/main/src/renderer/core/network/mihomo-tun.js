// @ts-check
"use strict";

const { isIP } = require("../../../shared/core/network/browser-ip");

const TUN_STACKS = ["gvisor", "system", "mixed", "mips"];
const FILTER_MODES = ["blacklist", "whitelist", "rule"];
const CACHE_ALGORITHMS = ["", "lru", "arc"];
const domainRules = new Set([
    "DOMAIN",
    "DOMAIN-SUFFIX",
    "DOMAIN-KEYWORD",
    "DOMAIN-WILDCARD",
    "DOMAIN-REGEX",
    "GEOSITE",
    "RULE-SET"
]);

/** @param {unknown} value @param {Record<string,Record<string,unknown>>} [providers] */
function validFakeIpRule(value, providers) {
    if (typeof value !== "string" || /[\r\n]/.test(value)) return false;
    const fields = value.split(",").map((part) => part.trim());
    const type = fields[0].toUpperCase();
    // Mihomo uses the final field for regexes, the second for MATCH and
    // the third for other domain rules (which may carry extra parameters).
    const target = type === "MATCH" ? fields[1] : type === "DOMAIN-REGEX" ? fields.at(-1) : fields[2];
    if (!target || !["real-ip", "fake-ip"].includes(target.toLowerCase())) return false;
    if (type === "MATCH") return true;
    if (!domainRules.has(type) || fields.length < 3 || !fields[1]) return false;
    if (type !== "RULE-SET" || !providers) return true;
    const name = fields[1];
    return (
        Object.hasOwn(providers, name) &&
        ["domain", "classical"].includes(String(providers[name]?.behavior).toLowerCase())
    );
}

/** @param {unknown} value */
function asList(value) {
    return Array.isArray(value) ? value.filter((entry) => typeof entry === "string") : [];
}

/** @param {unknown} value */
function textField(value) {
    return typeof value === "number" || typeof value === "string" ? String(value) : "";
}
/** @param {Partial<MihomoTunOptions>} [stored] @returns {MihomoTunOptions} */
function mihomoTunOptions(stored = {}) {
    return {
        stackType: typeof stored?.stackType === "number" && TUN_STACKS[stored.stackType] ? stored.stackType : null,
        autoRoute: stored?.autoRoute !== false,
        strictRoute: stored?.strictRoute === true,
        device: textField(stored?.device),
        mtu: textField(stored?.mtu),
        includeInterface: asList(stored?.includeInterface),
        excludeInterface: asList(stored?.excludeInterface),
        cacheAlgorithm:
            stored?.cacheAlgorithm && CACHE_ALGORITHMS.includes(stored.cacheAlgorithm) ? stored.cacheAlgorithm : "",
        cacheMaxSize: textField(stored?.cacheMaxSize),
        fakeIpRange: textField(stored?.fakeIpRange),
        fakeIpRange6: textField(stored?.fakeIpRange6),
        routeAddress: asList(stored?.routeAddress),
        routeExcludeAddress: asList(stored?.routeExcludeAddress),
        routeAddressSet: asList(stored?.routeAddressSet),
        routeExcludeAddressSet: asList(stored?.routeExcludeAddressSet),
        respectRules: stored?.respectRules === true,
        proxyServerNameserver: asList(stored?.proxyServerNameserver),
        proxyServerNameserverPolicy:
            stored?.proxyServerNameserverPolicy &&
            typeof stored.proxyServerNameserverPolicy === "object" &&
            !Array.isArray(stored.proxyServerNameserverPolicy)
                ? { ...stored.proxyServerNameserverPolicy }
                : {},
        directNameserver: asList(stored?.directNameserver),
        followPolicy: stored?.followPolicy === true,
        filterMode: stored?.filterMode && FILTER_MODES.includes(stored.filterMode) ? stored.filterMode : "blacklist",
        filterRules: asList(stored?.filterRules),
        redirHost: stored?.redirHost === true
    };
}

/**
 * @typedef {{
 *   stackType: number | null, autoRoute: boolean, strictRoute: boolean,
 *   device:string, mtu:string, includeInterface:string[], excludeInterface:string[],
 *   cacheAlgorithm:string, cacheMaxSize:string, fakeIpRange:string, fakeIpRange6:string,
 *   routeAddress: string[], routeExcludeAddress: string[], routeAddressSet:string[], routeExcludeAddressSet:string[], respectRules: boolean,
 *   proxyServerNameserverPolicy:Record<string,string|string[]>,
 *   proxyServerNameserver: string[], directNameserver: string[], followPolicy: boolean,
 *   filterMode: string, filterRules: string[], redirHost: boolean
 * }} MihomoTunOptions
 */

/** @param {string} cidr */
function validPrefix(cidr) {
    const [ip, bits, extra] = cidr.split("/");
    const family = /^[0-9a-f.:]+$/i.test(ip) && isIP(ip);
    return (
        !!family &&
        extra === undefined &&
        /^(?:0|[1-9]\d{0,2})$/.test(bits) &&
        Number(bits) <= (family === 4 ? 32 : 128)
    );
}

/** Mihomo reserves four addresses and excludes the final address of each pool.
 * @param {string} value @param {4|6} family */
function validFakeRange(value, family) {
    const [address, width] = value.split("/");
    return validPrefix(value) && isIP(address) === family && Number(width) <= (family === 4 ? 29 : 125);
}

/** @param {string} value @param {number} maximum */
function optionalPositive(value, maximum) {
    return !value || (/^[1-9]\d*$/.test(value) && Number(value) <= maximum);
}

/** @param {Record<string,unknown> | undefined} dns */
function missingProxyResolvers(dns) {
    const policy = dns?.["proxy-server-nameserver-policy"];
    return (
        (dns?.["respect-rules"] === true || (!!policy && typeof policy === "object" && !!Object.keys(policy).length)) &&
        !asList(dns?.["proxy-server-nameserver"]).some((server) => server.trim())
    );
}

/** @param {MihomoTunOptions} options @param {boolean} redirect @param {import("../../../shared/core/i18n/language").TranslationClient} labels */
function tunSettingsError(options, redirect, labels) {
    if (!optionalPositive(options.mtu, 65535)) return labels.tunMtuInvalid();
    if (!optionalPositive(options.cacheMaxSize, 2147483647)) return labels.tunCacheSizeInvalid();
    if (options.includeInterface.length && options.excludeInterface.length) return labels.tunInterfacesConflict();
    if (
        [...options.includeInterface, ...options.excludeInterface, ...(options.device ? [options.device] : [])].some(
            (item) => !item.trim() || /[\r\n]/.test(item)
        )
    )
        return labels.tunInterfaceInvalid();
    if (
        !options.redirHost &&
        ((options.fakeIpRange && !validFakeRange(options.fakeIpRange, 4)) ||
            (options.fakeIpRange6 && !validFakeRange(options.fakeIpRange6, 6)))
    )
        return labels.tunFakeRangeInvalid();
    if (redirect && !options.autoRoute) return labels.autoRedirectRequiresRoute();
    if (redirect && [...options.routeAddressSet, ...options.routeExcludeAddressSet].some((name) => !name.trim()))
        return labels.tunRouteSetInvalid();
    if (![...options.routeAddress, ...options.routeExcludeAddress].every(validPrefix)) return labels.tunRouteInvalid();
    if (
        missingProxyResolvers({
            "respect-rules": options.respectRules,
            "proxy-server-nameserver": options.proxyServerNameserver,
            "proxy-server-nameserver-policy": options.proxyServerNameserverPolicy
        })
    )
        return labels.tunResolversRequired();
    if (
        [...options.proxyServerNameserver, ...options.directNameserver].some((value) => !value.trim()) ||
        Object.entries(options.proxyServerNameserverPolicy).some(([key, value]) => {
            const list = Array.isArray(value) ? value : [value];
            return !key.trim() || !list.length || list.some((item) => typeof item !== "string" || !item.trim());
        })
    )
        return labels.tunResolverEmpty();
    if (
        !options.redirHost &&
        options.filterMode === "rule" &&
        (!options.filterRules.length || !options.filterRules.every((value) => validFakeIpRule(value)))
    )
        return labels.tunFilterRuleInvalid();
    return "";
}

/** @param {{tun:Record<string,unknown>, dns:Record<string,unknown>}} config @param {MihomoTunOptions} options @param {boolean} [redirect] */
function applyMihomoTunOptions({ tun, dns }, options, redirect = false) {
    if (options.stackType !== null) tun.stack = TUN_STACKS[options.stackType];
    tun["auto-route"] = options.autoRoute;
    if (options.strictRoute) tun["strict-route"] = true;
    if (options.mtu) tun.mtu = Number(options.mtu);
    if (options.device) tun.device = options.device.trim();
    if (options.includeInterface.length) tun["include-interface"] = options.includeInterface;
    if (options.excludeInterface.length) tun["exclude-interface"] = options.excludeInterface;
    if (options.cacheAlgorithm) dns["cache-algorithm"] = options.cacheAlgorithm;
    if (options.cacheMaxSize) dns["cache-max-size"] = Number(options.cacheMaxSize);
    if (!options.redirHost) {
        if (options.fakeIpRange) dns["fake-ip-range"] = options.fakeIpRange;
        if (options.fakeIpRange6) dns["fake-ip-range6"] = options.fakeIpRange6;
    }
    if (options.routeAddress.length) tun["route-address"] = options.routeAddress;
    if (options.routeExcludeAddress.length) tun["route-exclude-address"] = options.routeExcludeAddress;
    if (redirect && options.routeAddressSet.length) tun["route-address-set"] = options.routeAddressSet;
    if (redirect && options.routeExcludeAddressSet.length)
        tun["route-exclude-address-set"] = options.routeExcludeAddressSet;
    if (options.respectRules) dns["respect-rules"] = true;
    if (options.proxyServerNameserver.length) dns["proxy-server-nameserver"] = options.proxyServerNameserver;
    if (Object.keys(options.proxyServerNameserverPolicy).length)
        dns["proxy-server-nameserver-policy"] = options.proxyServerNameserverPolicy;
    if (options.directNameserver.length) dns["direct-nameserver"] = options.directNameserver;
    if (options.followPolicy) dns["direct-nameserver-follow-policy"] = true;
    if (options.redirHost) {
        dns["enhanced-mode"] = "redir-host";
        delete dns["fake-ip-filter"];
    } else if (options.filterMode !== "blacklist") {
        dns["fake-ip-filter-mode"] = options.filterMode;
        // Rule mode uses complete rules. Never reuse or erase the legacy domain list.
        if (options.filterMode === "rule") dns["fake-ip-filter"] = options.filterRules;
    }
}

module.exports = {
    TUN_STACKS,
    FILTER_MODES,
    CACHE_ALGORITHMS,
    validFakeRange,
    mihomoTunOptions,
    tunSettingsError,
    missingProxyResolvers,
    validFakeIpRule,
    applyMihomoTunOptions
};
