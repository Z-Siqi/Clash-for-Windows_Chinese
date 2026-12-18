// @ts-check
"use strict";

/** @typedef {"SET_LOG_FILE_PATH" | "SET_DETECTED_INTERFACE_NAME" | "SET_CURRENT_ROUTE_PATH" | "SET_ROUTER_HIJACK_MAC_ADDRESSES" | "SET_ROUTER_HIJACK_IDENTITY_TOKENS" | "SET_TUN_SETTINGS" | "SET_IS_SYSTEM_PROXY_ON" | "CHANGE_IS_TUN_ENABLE" | "CHANGE_IS_MIXIN_ENABLE"} CachedMutationName */
/** @typedef {"logFilePath" | "detectedInterfaceName" | "currentRoutePath" | "routerHijackMacAddresses" | "routerHijackIdentityTokens" | "tunSettings" | "isSystemProxyOn" | "isTunEnable" | "isMixinEnable"} CachedField */
/** @typedef {"LAST_LOG_FILE_PATH" | "DETECTED_INTERFACE_NAME" | "CURRENT_ROUTE_PATH" | "ROUTER_HIJACK_MAC_ADDRESSES" | "ROUTER_HIJACK_IDENTITY_TOKENS" | "TUN_SETTINGS" | "SYSTEM_PROXY" | "IS_TUN" | "IS_MIXIN"} CachePreferenceName */
/** @typedef {"isTun" | "isMixin"} MirrorField */
/** @typedef {Record<string, unknown> & {matchedSSID: string}} PublicationState */
/** @typedef {(state: PublicationState, payload: Record<string, unknown>) => void} CachedTransition */
/** @typedef {[CachedMutationName, CachedField, CachePreferenceName, boolean?, MirrorField?]} CacheBinding */
/** @typedef {{persistence: {cache: {put: (key: string, value: unknown) => void}, keys: Record<CachePreferenceName, string>}, mirrors: Partial<Record<MirrorField, unknown>>, transitions: Record<CachedMutationName, CachedTransition>}} CachePublicationDependencies */

/** @type {CacheBinding[]} */
const bindings = [
    ["SET_LOG_FILE_PATH", "logFilePath", "LAST_LOG_FILE_PATH"],
    ["SET_DETECTED_INTERFACE_NAME", "detectedInterfaceName", "DETECTED_INTERFACE_NAME"],
    ["SET_CURRENT_ROUTE_PATH", "currentRoutePath", "CURRENT_ROUTE_PATH"],
    ["SET_ROUTER_HIJACK_MAC_ADDRESSES", "routerHijackMacAddresses", "ROUTER_HIJACK_MAC_ADDRESSES"],
    ["SET_ROUTER_HIJACK_IDENTITY_TOKENS", "routerHijackIdentityTokens", "ROUTER_HIJACK_IDENTITY_TOKENS"],
    ["SET_TUN_SETTINGS", "tunSettings", "TUN_SETTINGS"],
    ["SET_IS_SYSTEM_PROXY_ON", "isSystemProxyOn", "SYSTEM_PROXY", true],
    ["CHANGE_IS_TUN_ENABLE", "isTunEnable", "IS_TUN", true, "isTun"],
    ["CHANGE_IS_MIXIN_ENABLE", "isMixinEnable", "IS_MIXIN", true, "isMixin"]
];

// Values are opaque to this owner: the shared transition computes a draft, and
// cache failure must leave both Vue state and the startup mirror unchanged.
class CachedStatePublication {
    #dependencies;
    /** @param {CachePublicationDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }
    /** @param {CacheBinding} binding @returns {CachedTransition} */
    #wrap([name, field, key, ssidScoped, mirror]) {
        return (state, payload) => {
            const { persistence, transitions, mirrors } = this.#dependencies;
            const next = { ...state };
            transitions[name](next, payload);
            // Network-specific overrides are temporary, ordinary choices persist.
            if (!ssidScoped || state.matchedSSID === "") persistence.cache.put(persistence.keys[key], next[field]);
            state[field] = next[field];
            if (mirror) mirrors[mirror] = next[field];
        };
    }
    bindings() {
        /** @type {[CachedMutationName, CachedTransition][]} */
        const entries = bindings.map((binding) => [binding[0], this.#wrap(binding)]);
        return Object.fromEntries(entries);
    }
}

module.exports = { CachedStatePublication };
