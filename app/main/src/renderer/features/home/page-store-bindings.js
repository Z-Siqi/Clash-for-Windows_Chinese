// @ts-check
"use strict";

/** @typedef {import("vue").ComponentCustomProperties["$store"]["state"]["app"]} HomeStoreState */
/** @typedef {(...args: unknown[]) => unknown} StoreMethod */
/**
 * @typedef {object} HomeStoreBindingsDependencies
 * @property {(mappings: Record<string, (state: {app: HomeStoreState}) => unknown>) => Record<string, () => unknown>} mapState
 * @property {(names: string[]) => Record<string, () => unknown>} mapGetters
 * @property {(mappings: Record<string, string>) => Record<string, StoreMethod>} mapMutations
 * @property {(mappings: string[] | Record<string, string>) => Record<string, StoreMethod>} mapActions
 */

/** @param {HomeStoreBindingsDependencies} Vuex */
function createHomeStoreBindings(Vuex) {
    return {
        computed: {
            ...Vuex.mapState({
                pfs: (state) => state.app.profiles,
                devMode: (state) => state.app.isDevMode,
                profiles: (state) => state.app.profiles,
                profileSelectionUnconfirmed: (state) => state.app.profileSelectionUnconfirmed,
                profilesRecovery: (state) => state.app.profilesRecovery,
                clashPath: (state) => state.app.clashPath,
                clashStatus: (state) => state.app.clashStatus,
                confData: (state) => state.app.confData,
                profilesPath: (state) => state.app.profilesPath,
                isMixinEnable: (state) => state.app.isMixinEnable,
                isTunEnable: (state) => state.app.isTunEnable,
                status: (state) => state.app.status,
                clashAxiosFlyingRequestCount: (state) => state.app.clashAxiosFlyingRequestCount,
                logFilePath: (state) => state.app.logFilePath,
                shouldUseDarkTheme: (state) => state.app.shouldUseDarkTheme,
                detectedInterfaceName: (state) => state.app.detectedInterfaceName,
                isAppSuspend: (state) => state.app.isAppSuspend,
                innerServerPort: (state) => state.app.innerServerPort,
                isLocalMode: (state) => state.app.isLocalMode,
                isLaunching: (state) => state.app.isLaunching,
                isWindowShow: (state) => state.app.isWindowShow,
                menuItems: (state) => state.app.menuItems,
                isSystemProxyOn: (state) => state.app.isSystemProxyOn,
                isSubViewShow: (state) => state.app.isSubViewShow,
                currentRoutePath: (state) => state.app.currentRoutePath,
                mode: (state) => state.app.mode,
                isSilentUpgraded: (state) => state.app.isSilentUpgraded,
                tunSettings: (state) => state.app.tunSettings,
                userDNS: (state) => state.app.userDNS
            }),
            ...Vuex.mapGetters([
                "resourcesPath",
                "filesPath",
                "mixedPort",
                "controllerPort",
                "secret",
                "clashAxiosClient",
                "clashGotClient",
                "fontFamily",
                "clashBinaryPath",
                "menuItemsWithOrder"
            ])
        },
        methods: {
            ...Vuex.mapMutations({
                setProfilesRecovery: "SET_PROFILES_RECOVERY",
                setIsDevMode: "SET_IS_DEV_MODE",
                setConfData: "SET_CONF_DATA",
                setClashPath: "SET_CLASH_PATH",
                setClashStatus: "SET_CLASH_STATUS",
                setProfilesPath: "SET_PROFILES_PATH",
                setLogFilePath: "SET_LOG_FILE_PATH",
                changeIsMixinEnable: "CHANGE_IS_MIXIN_ENABLE",
                changeIsTunEnable: "CHANGE_IS_TUN_ENABLE",
                setExePath: "SET_EXE_PATH",
                appendError: "APPEND_ERROR",
                addClashAxiosFlyingRequestCount: "ADD_AXIOS_FLYING_REQUEST_COUNT",
                setShouldUseDarkTheme: "SET_SHOULD_USE_DARK_THEME",
                setDetectedInterfaceName: "SET_DETECTED_INTERFACE_NAME",
                setIsWindowShow: "SET_IS_WINDOW_SHOW",
                setIsAppSuspend: "SET_IS_APP_SUSPEND",
                setIsLocalMode: "SET_IS_LOCAL_MODE",
                setIsLaunching: "SET_IS_LAUNCHING",
                setMenuItems: "SET_MENU_ITEMS",
                setIsSystemProxyOn: "SET_IS_SYSTEM_PROXY_ON",
                setCurrentRoutePath: "SET_CURRENT_ROUTE_PATH",
                addProfileRefreshTimes: "ADD_PROFILE_REFRESH_TIMES",
                setCurrentProfilePayload: "SET_CURRENT_PROFILE_PAYLOAD",
                setIsSilentUpgraded: "SET_IS_SILENT_UPGRADED",
                setUserDNS: "SET_USER_DNS",
                setMatchedSSID: "SET_MATCHED_SSID"
            }),
            ...Vuex.mapActions(["setMode"]),
            ...Vuex.mapActions({
                changeProfile: "CHANGE_PROFILE",
                changeProfileIndex: "CHANGE_PROFILES_INDEX",
                loadProfiles: "LOAD_PROFILES"
            })
        }
    };
}

module.exports = { createHomeStoreBindings };
