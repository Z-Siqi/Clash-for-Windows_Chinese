// @ts-check
"use strict";

// Existing browser cache keys. GUI preference defaults live in shared/features/settings.
const localStorageKeys = {
    SYSTEM_PROXY: "systemProxy",
    LAST_CLASH_PID: "lastClashPID",
    LAST_USER_EXE_PIDS: "lastUserExePids",
    LAST_LOG_FILE_PATH: "lastLogFilePath",
    AD_IMAGES: "adImages",
    CONNECTION_ORDER_INDEX: "connectionOrderIndex",
    CONNECTION_ORDER_REVERSE_TAGS: "connectionOrderReverseTags",
    AUTO_LAUNCH: "autoLaunch",
    GEOIP_URL: "geoipDownloadRawURL",
    GEOIP_TOKEN: "geoipDownloadToken",
    TAP_INFO: "tapInfo",
    PROXY_SHOW_SEC_IDXS: "proxyShowSecIdxs",
    PROXY_HIDE_TIMEOUT_SEC_NAMES: "proxyHideTimeoutSecNames",
    PROXY_FILTER_KEYWORD: "proxyFilterKeyword",
    IS_PIN_ENABLED: "isPinEnabled",
    MENU_ITEM_ORDER: "menuItemOrder",
    CURRENT_ROUTE_PATH: "currentRoutePath",
    DETECTED_INTERFACE_NAME: "detectedInterfaceName",
    SYSTEM_PROXY_COMMAND: "systemProxyCommand",
    IS_DIFF_EIDTOR_SEPARATED: "isDiffEditorSeparated",
    IS_LIGHTWEIGHT_MODE_CLOSE: "isLightweightModeClose",
    IS_MIXIN: "isProfileMixin",
    LAST_VERSION_CODE: "lastVersionCode",
    ROUTER_HIJACK_MAC_ADDRESSES: "routerHijackMacAddresses",
    ROUTER_HIJACK_IDENTITY_TOKENS: "routerHijackIdentityTokens",
    DHCP_MAC_ALIAS: "dhcpMacAlias",
    TUN_SETTINGS: "tunSettings",
    IS_TUN: "isTunEnabled",
    LOG_MOUDLE_LEVEL: "logModuleLevel",
    LOG_MODULE_STYLE: "logModuleStyle",
    LOG_MODULE_SEARCH_TEXT: "logModuleSearchText",
    CONNECTION_MODULE_SEARCH_TEXT: "connectionModuleSearchText",
    TEST_SCRIPT_CONTENT: "testScriptContent"
};

module.exports = { localStorageKeys };
