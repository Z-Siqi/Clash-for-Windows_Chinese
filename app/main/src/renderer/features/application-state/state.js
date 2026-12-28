// @ts-check
"use strict";

/**
 * @param {{connectionStatus: typeof import("./status").connectionStatus,
 * proxyStatus: typeof import("./status").proxyStatus,
 * cache: {get:(key:string)=>unknown}, keys:Record<"CURRENT_ROUTE_PATH"|"DETECTED_INTERFACE_NAME"|"IS_MIXIN"|"IS_TUN"|"LAST_LOG_FILE_PATH"|"ROUTER_HIJACK_IDENTITY_TOKENS"|"ROUTER_HIJACK_MAC_ADDRESSES"|"SYSTEM_PROXY"|"TUN_SETTINGS",string>}} dependencies
 */
function createAppState({ connectionStatus, proxyStatus, cache, keys }) {
    const tunSettings = cache.get(keys.TUN_SETTINGS);
    const cachedText = (/** @type {string} */ key) => {
        const value = cache.get(key);
        return typeof value === "string" ? value : "";
    };
    const cachedFlag = (/** @type {string} */ key) => cache.get(key) === true;
    const cachedStrings = (/** @type {string} */ key) => {
        const value = cache.get(key);
        return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
    };
    return {
        isDevMode: false,
        clashPath: "",
        clashStatus: connectionStatus.DISCONNECTED,
        profilesPath: "",
        profiles: /** @type {import("../../../shared/core/ipc/contracts").ProfileList} */ ({ files: [], index: -1 }),
        profileSelectionUnconfirmed: false,
        profilesRecovery: /** @type {import("../../../shared/core/ipc/contracts").ProfileRecovery | null} */ (null),
        confData: /** @type {Record<string, unknown>} */ ({}),
        logFilePath: cachedText(keys.LAST_LOG_FILE_PATH),
        isMixinEnable: cachedFlag(keys.IS_MIXIN),
        exePath: "",
        errors: /** @type {string[]} */ ([]),
        status: proxyStatus.INIT,
        clashAxiosFlyingRequestCount: 0,
        settings: /** @type {import("../../core/storage/application-settings").ApplicationSettings} */ ({}),
        shouldUseDarkTheme: false,
        detectedInterfaceName: cachedText(keys.DETECTED_INTERFACE_NAME),
        isWindowShow: false,
        isAppSuspend: false,
        innerServerPort: 0,
        isLocalMode: true,
        isLaunching: true,
        menuItems: ["general", "proxy", "server", "log", "connection", "setting", "about"].map((route) => ({
            path: `/home/${route}`
        })),
        isSystemProxyOn: cachedFlag(keys.SYSTEM_PROXY),
        isSubViewShow: false,
        currentRoutePath: cachedText(keys.CURRENT_ROUTE_PATH) || "/home/general",
        profileRefreshTimes: 0,
        proxyRefreshTimes: 0,
        mode: "rule",
        routerHijackMacAddresses: cachedStrings(keys.ROUTER_HIJACK_MAC_ADDRESSES),
        routerHijackIdentityTokens: cachedStrings(keys.ROUTER_HIJACK_IDENTITY_TOKENS),
        currentProfilePayload: /** @type {Record<string, unknown>} */ ({}),
        isSilentUpgraded: false,
        tunSettings: tunSettings && typeof tunSettings === "object" && !Array.isArray(tunSettings) ? tunSettings : {},
        proxyOperationState: { busy: false, operation: "", target: null },
        isTunEnable: cachedFlag(keys.IS_TUN),
        isFirewallRuleExist: false,
        userDNS: /** @type {string[] | null} */ (null),
        matchedSSID: ""
    };
}

module.exports = { createAppState };
