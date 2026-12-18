// @ts-check
"use strict";

/** @typedef {Record<string, unknown> & {isDevMode: boolean, isWindowShow: boolean, clashStatus: string | symbol, errors: unknown[], clashAxiosFlyingRequestCount: number, isSubViewShow: boolean, profileRefreshTimes: number, proxyRefreshTimes: number, mode: string}} ApplicationState */
/** @typedef {(state: ApplicationState, payload: Record<string, unknown>) => void} StateTransition */
/** @typedef {ReturnType<typeof setTimeout> | number | undefined} StateTimerHandle */
/** @typedef {{paths: {normalize: (value: string) => string}, statuses: {CONNECTED: string | symbol, DISCONNECTED: string | symbol}, timers: {schedule: (callback: () => void, delay: number) => StateTimerHandle, cancel: (handle: StateTimerHandle) => void}}} StateTransitionDependencies */

/** @satisfies {Record<string, [string, string]>} */
const fields = {
    CHANGE_IS_MIXIN_ENABLE: ["isMixinEnable", "isMixin"],
    SET_CONF_DATA: ["confData", "data"],
    CHANGE_STATUS: ["status", "status"],
    SET_SETTINGS_OBJECT: ["settings", "obj"],
    SET_SHOULD_USE_DARK_THEME: ["shouldUseDarkTheme", "shouldUseDarkTheme"],
    SET_DETECTED_INTERFACE_NAME: ["detectedInterfaceName", "interfaceName"],
    SET_IS_WINDOW_SHOW: ["isWindowShow", "isShow"],
    SET_IS_APP_SUSPEND: ["isAppSuspend", "isSuspend"],
    SET_INNER_SERVER_PORT: ["innerServerPort", "port"],
    SET_IS_LOCAL_MODE: ["isLocalMode", "isLocal"],
    SET_IS_LAUNCHING: ["isLaunching", "isLaunching"],
    SET_MENU_ITEMS: ["menuItems", "items"],
    SET_IS_SYSTEM_PROXY_ON: ["isSystemProxyOn", "isOn"],
    SET_CURRENT_ROUTE_PATH: ["currentRoutePath", "path"],
    SET_ROUTER_HIJACK_MAC_ADDRESSES: ["routerHijackMacAddresses", "addresses"],
    SET_CURRENT_PROFILE_PAYLOAD: ["currentProfilePayload", "payload"],
    SET_ROUTER_HIJACK_IDENTITY_TOKENS: ["routerHijackIdentityTokens", "tokens"],
    SET_IS_SILENT_UPGRADED: ["isSilentUpgraded", "isUpgraded"],
    SET_TUN_SETTINGS: ["tunSettings", "settings"],
    CHANGE_IS_TUN_ENABLE: ["isTunEnable", "isTun"],
    SET_IS_FIREWALL_RULE_EXIST: ["isFirewallRuleExist", "isExist"],
    SET_PROXY_OPERATION_STATE: ["proxyOperationState", "state"],
    SET_PROFILES_RECOVERY: ["profilesRecovery", "recovery"],
    SET_USER_DNS: ["userDNS", "dns"],
    SET_MATCHED_SSID: ["matchedSSID", "ssid"]
};

class ApplicationStateTransitions {
    #dependencies;
    /** @type {{handle?: StateTimerHandle} | undefined} */
    #pendingHide;
    #disposed = false;
    /** @param {StateTransitionDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }
    /** @param {ApplicationState} state @param {{isDevMode: boolean}} payload */
    setDevelopment(state, { isDevMode }) {
        state.isDevMode = isDevMode;
        if (isDevMode) state.isWindowShow = true;
    }
    /** @param {ApplicationState} state @param {{status: unknown}} payload */
    setConnectionStatus(state, { status }) {
        const { CONNECTED, DISCONNECTED } = this.#dependencies.statuses;
        if (status === CONNECTED) state.clashStatus = CONNECTED;
        else if (status === DISCONNECTED) state.clashStatus = DISCONNECTED;
    }
    /** @param {ApplicationState} state @param {{error: unknown}} payload */
    appendError(state, { error }) {
        state.errors = [...state.errors, error];
    }
    /** @param {ApplicationState} state @param {{count: number}} payload */
    addRequests(state, { count }) {
        state.clashAxiosFlyingRequestCount += count;
    }
    #cancelHide() {
        const pending = this.#pendingHide;
        this.#pendingHide = undefined;
        if (pending) this.#dependencies.timers.cancel(pending.handle);
    }
    /** @param {ApplicationState} state @param {{isShow: boolean}} payload */
    setSubview(state, { isShow }) {
        if (this.#disposed) return;
        this.#cancelHide();
        if (isShow) state.isSubViewShow = true;
        else {
            /** @type {{handle?: StateTimerHandle}} */
            const pending = {};
            this.#pendingHide = pending;
            pending.handle = this.#dependencies.timers.schedule(() => {
                // Cancellation may race a queued callback. Only its own pending
                // close may publish; a new opening or disposal retires it.
                if (this.#disposed || this.#pendingHide !== pending) return;
                this.#pendingHide = undefined;
                state.isSubViewShow = false;
            }, 50);
        }
    }
    /** @param {ApplicationState} state @param {{times?: number}} payload */
    refreshProfiles(state, { times = 1 }) {
        state.profileRefreshTimes += times;
    }
    /** @param {ApplicationState} state @param {{times?: number}} payload */
    refreshProxies(state, { times = 1 }) {
        state.proxyRefreshTimes += times;
    }
    /** @param {ApplicationState} state @param {{mode: string}} payload */
    setMode(state, { mode }) {
        if (["direct", "rule", "global", "script"].includes(mode)) state.mode = mode;
    }
    bindings() {
        /** @type {[string, (state:Record<string,unknown>,payload:Record<string,unknown>)=>void][]} */
        const entries = Object.entries(fields).map(([name, [field, key]]) => [
            name,
            (state, payload) => {
                state[field] = payload[key];
            }
        ]);
        /** @type {Record<string, (state:Record<string,unknown>,payload:Record<string,unknown>)=>void>} */
        const mutations = Object.fromEntries(entries);
        for (const [name, field] of [
            ["SET_CLASH_PATH", "clashPath"],
            ["SET_PROFILES_PATH", "profilesPath"],
            ["SET_LOG_FILE_PATH", "logFilePath"],
            ["SET_EXE_PATH", "exePath"]
        ]) {
            mutations[name] = (state, { path }) => {
                if (typeof path !== "string") throw new TypeError("Application paths must be strings");
                state[field] = this.#dependencies.paths.normalize(path);
            };
        }
        return {
            .../** @type {Record<keyof typeof fields | "SET_LOG_FILE_PATH" | "SET_CLASH_PATH" | "SET_PROFILES_PATH" | "SET_EXE_PATH", (state:Record<string,unknown>,payload:Record<string,unknown>)=>void>} */ (
                mutations
            ),
            SET_IS_DEV_MODE: this.setDevelopment.bind(this),
            SET_CLASH_STATUS: this.setConnectionStatus.bind(this),
            APPEND_ERROR: this.appendError.bind(this),
            ADD_AXIOS_FLYING_REQUEST_COUNT: this.addRequests.bind(this),
            SET_IS_SUB_VIEW_SHOW: this.setSubview.bind(this),
            ADD_PROFILE_REFRESH_TIMES: this.refreshProfiles.bind(this),
            ADD_PROXY_REFRESH_TIMES: this.refreshProxies.bind(this),
            CHANGE_MODE: this.setMode.bind(this)
        };
    }
    dispose() {
        if (this.#disposed) return;
        this.#disposed = true;
        this.#cancelHide();
    }
}

module.exports = { ApplicationStateTransitions };
