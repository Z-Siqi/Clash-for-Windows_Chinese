// @ts-check
"use strict";

const { CORE_TYPES, normalizeCoreType } = require("./core-selection");

const ROUTING_MODES = Object.freeze(["global", "rule", "direct", "script"]);
const commonNodes = ["ss", "vmess", "socks5", "http", "ssr", "snell", "trojan", "vless", "wireguard"];
const mihomoNodes = [
    "anytls",
    "hysteria",
    "hysteria2",
    "tuic",
    "ssh",
    "direct",
    "reject",
    "dns",
    "shadowquic",
    "gost-relay",
    "rematch",
    "mieru",
    "sudoku",
    "masque",
    "trusttunnel",
    "openvpn",
    "tailscale",
    "zerotier",
    "easytier"
];
const commonRules = [
    "DOMAIN-SUFFIX",
    "DOMAIN",
    "DOMAIN-KEYWORD",
    "IP-CIDR",
    "IP-CIDR6",
    "SRC-IP-CIDR",
    "GEOIP",
    "PROCESS-NAME",
    "PROCESS-PATH",
    "DST-PORT",
    "SRC-PORT",
    "RULE-SET",
    "MATCH"
];
const mihomoRules = [
    "DOMAIN-REGEX",
    "DOMAIN-WILDCARD",
    "GEOSITE",
    "SRC-GEOIP",
    "IP-ASN",
    "SRC-IP-ASN",
    "IP-SUFFIX",
    "SRC-IP-SUFFIX",
    "IN-PORT",
    "DSCP",
    "PROCESS-NAME-REGEX",
    "PROCESS-PATH-REGEX",
    "PROCESS-NAME-WILDCARD",
    "PROCESS-PATH-WILDCARD",
    "NETWORK",
    "IN-TYPE",
    "IN-USER",
    "IN-NAME",
    "REMATCH-NAME",
    "AND",
    "OR",
    "NOT",
    "SUB-RULE"
];

/** @param {unknown} coreType */
function isMihomo(coreType) {
    return normalizeCoreType(coreType) === CORE_TYPES.MIHOMO;
}

/** @typedef {{type?:string,fixed?:string,hidden?:boolean}} LiveGroup */
/** @param {LiveGroup} group */
function hasPinState(group) {
    return typeof group.fixed === "string" && (group.type === "URLTest" || group.type === "Fallback");
}
/** @param {unknown} coreType @param {LiveGroup} group */
function canPinGroup(coreType, group) {
    return isMihomo(coreType) && hasPinState(group);
}

/** @param {unknown} coreType @param {LiveGroup} group */
function selectableGroup(coreType, group) {
    return group.hidden !== true && (group.type === "Selector" || canPinGroup(coreType, group));
}

/** @param {string} group @param {string|null} member */
function selectableMember(group, member) {
    // Legacy Clash can list its generated GLOBAL inside itself when the
    // profile also declares a group with that name.
    return group !== "GLOBAL" || member !== "GLOBAL";
}

/** @param {unknown} coreType */
function proxyTypes(coreType) {
    return isMihomo(coreType) ? [...commonNodes, ...mihomoNodes] : [...commonNodes];
}

/** @param {unknown} coreType @param {string} [platform] */
function ruleTypes(coreType, platform) {
    return isMihomo(coreType)
        ? [...commonRules, ...mihomoRules, ...(platform === "linux" ? ["UID"] : [])]
        : [...commonRules, "SCRIPT"];
}

class CoreCapabilities {
    /** @param {unknown} coreType */
    supportsScriptMode(coreType) {
        return normalizeCoreType(coreType) === CORE_TYPES.CLASH;
    }

    /** @param {unknown} coreType */
    builtinProxyTargets(coreType) {
        return normalizeCoreType(coreType) === CORE_TYPES.CLASH
            ? ["DIRECT", "REJECT", "GLOBAL"]
            : ["DIRECT", "REJECT", "REJECT-DROP", "PASS", "PASS-RULE", "COMPATIBLE", "GLOBAL"];
    }

    /** @param {unknown} coreType */
    builtinGroupMembers(coreType) {
        // The implicit GLOBAL is only created after parsing explicit groups.
        return this.builtinProxyTargets(coreType).filter((name) => name !== "GLOBAL");
    }

    /** @param {unknown} coreType @param {string} name @param {boolean} isGroup */
    reservedProxyName(coreType, name, isGroup) {
        if (name === "GLOBAL" && isGroup && isMihomo(coreType)) return false;
        return this.builtinProxyTargets(coreType).includes(name);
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
    isMihomo,
    canPinGroup,
    hasPinState,
    selectableGroup,
    selectableMember,
    proxyTypes,
    ruleTypes,
    builtinGroupMembers: policy.builtinGroupMembers.bind(policy),
    reservedProxyName: policy.reservedProxyName.bind(policy),
    supportsScriptMode: policy.supportsScriptMode.bind(policy),
    builtinProxyTargets: policy.builtinProxyTargets.bind(policy),
    supportsAnyTls: policy.supportsAnyTls.bind(policy),
    isRoutingModeSupported: policy.isRoutingModeSupported.bind(policy),
    normalizeRoutingMode: policy.normalizeRoutingMode.bind(policy)
};
