// @ts-check
"use strict";

const { createProfileApplication } = require("../features/profiles/profile-application");
const { buildTunConfig } = require("../features/tun/build-tun-config");

const { prepareDisconnectCleanup } = require("../features/connections/disconnect-cleanup");
const { trackProfileRefresh } = require("../../shared/core/network/profile-refresh-state");
const { resolveTapMode, allowsLegacyTap, isTapDns } = require("../../shared/core/network/legacy-tap-policy");
const { createTranslator } = require("../../shared/core/i18n/language");
const { configApplyTimeout } = require("../../shared/core/network/config-apply-policy");

// Each dashboard owns one write chain and its last accepted/completed policy.
// Invalidating preparation preserves that chain: a submitted controller write
// must finish before the replacement request or any compensation can write.
class ProfileRefreshSession {
    #view;
    /** @type {import("./refresh-types").Pending|undefined} */
    #pending;
    /** @type {import("./refresh-types").Applied|undefined} */
    #applied;
    /** @type {import("./refresh-types").Accepted|undefined} */
    #acceptedTap;
    /** @type {import("./refresh-types").Completed|undefined} */
    #completed;
    #generation = 0;
    /** @type {AbortController|undefined} */
    #setupController;
    /** @param {import("./refresh-types").RefreshView} view */
    constructor(view) {
        this.#view = view;
    }
    invalidate() {
        this.#generation++;
        if (this.#pending) {
            this.#pending.invalidated = true;
            this.#pending.controller.abort();
        }
        this.#setupController?.abort();
    }
    /** @param {import("./refresh-types").RefreshDependencies} dependencies */
    refresh(dependencies) {
        const vm = this.#view;
        const predecessor = this.#pending;
        this.invalidate();
        /** @type {import("./refresh-types").Pending} */
        const request = { controller: new AbortController(), invalidated: false };
        const isCurrent = () => this.#pending === request && !request.invalidated;
        const run = async () => {
            if (!isCurrent()) return { success: false, message: null, superseded: true };
            const { platform, setDns, messages } = dependencies;
            const previous = this.#applied;
            const previousPolicy = this.#completed;
            const previousMenu = [...(vm.menuItems || [])];
            const state = {
                tun: vm.isTunEnable === true,
                mixin: vm.isMixinEnable === true,
                tapMode: resolveTapMode(vm.settings),
                tapAllowMulticast: vm.settings.tapAllowMulticast === true
            };
            const turnedOff =
                !!previous &&
                ((previous.tun && !state.tun) ||
                    (previous.mixin && !state.mixin) ||
                    previous.tapMode !== state.tapMode ||
                    previous.tapAllowMulticast !== state.tapAllowMulticast);
            const cleanup = await prepareDisconnectCleanup({
                api: vm.clashApi,
                settings: vm.settings,
                disconnecting: turnedOff && previous.tunnelActive,
                scope: "tunnel",
                // Legacy TAP enters the core through SOCKS. Its metadata cannot be
                // distinguished from macOS System Proxy or manually configured SOCKS.
                includeSocks: previous?.tapActive && vm.isSystemProxyOn !== true,
                onError: () => dependencies.onDisconnectCleanupError?.()
            });
            if (!isCurrent()) return { success: false, message: null, superseded: true };
            const accepted = /** @type {{payload?:import("./refresh-types").Accepted["config"]}} */ ({});
            const networkEffects = dependencies.profileNetworkEffects;
            const apply = createProfileApplication({
                ...dependencies,
                clashApi: vm.clashApi,
                effects: {
                    hasTap: async () => (await networkEffects.hasTap()) === true,
                    renewDhcp: () => networkEffects.renewDhcp(),

                    async detectInterface() {
                        vm.isDetectingProfileInterface = true;
                        try {
                            await vm.detectInterfaceName();
                            await vm.$nextTick?.();
                            return vm.finalInterfaceName;
                        } finally {
                            vm.isDetectingProfileInterface = false;
                        }
                    },
                    setPayload: (
                        /** @type {import("./refresh-types").Accepted["config"]} */ config,
                        /** @type {{submitted:string,tapAuthorized:boolean}} */ policy
                    ) => {
                        accepted.payload = config;
                        this.#acceptedTap = {
                            config,
                            submitted: policy?.submitted,
                            authorized: policy?.tapAuthorized === true,
                            profileTime: vm.profiles.files[vm.profiles.index]?.time,
                            ...state
                        };
                        vm.setCurrentProfilePayload({ payload: config });
                    },
                    /** @param {boolean} visible */
                    setProvidersVisible(visible) {
                        const items = vm.menuItems;
                        if (visible && !items.some((item) => item.path === "/home/provider")) {
                            vm.setMenuItems({ items: [...items, { path: "/home/provider" }] });
                        } else if (!visible)
                            vm.setMenuItems({ items: items.filter((item) => item.path !== "/home/provider") });
                    },
                    setDns,
                    /** @param {boolean} changed */
                    setDnsChanged(changed) {
                        vm.isUserDNSChanged = changed;
                    },
                    resetDns() {
                        return vm.resetDNS();
                    },
                    /** @param {string} mode */
                    switchMode(mode) {
                        return vm.switchMode(mode, false);
                    },
                    /** @param {{isCurrent:()=>boolean,signal?:AbortSignal}} options */
                    startTap(options) {
                        return vm.spawnTun2socks({ ...options, allowMulticast: state.tapAllowMulticast });
                    },
                    async stopTap() {
                        await vm.killSpawned(vm.tun2socks);
                        vm.tun2socks = null;
                    }
                }
            });
            const result = await apply({
                profiles: vm.profiles,
                profilesPath: vm.profilesPath,
                confData: vm.confData,
                settings: vm.settings,
                tunConfig: state.tun ? buildTunConfig(vm.tunSettings, platform, vm.settings.proxyCore) : null,
                mixinEnabled: state.mixin,
                isCurrent,
                signal: request.controller.signal
            });
            if (result.success) {
                const tunnelActive = !!(accepted.payload?.tun?.enable || vm.tun2socks);
                this.#applied = { ...state, tunnelActive, tapActive: !!vm.tun2socks };
                if (this.#acceptedTap)
                    this.#completed = { ...this.#acceptedTap, mode: vm.mode, tapActive: !!vm.tun2socks };
                await cleanup(!tunnelActive);
                if (isCurrent()) dependencies.onProfileApplied?.();
            } else if ("tapFailed" in result && result.tapFailed && isCurrent()) {
                const labels = dependencies.getLanguage?.() || createTranslator(1);
                let restored = false;
                try {
                    // A controller write has already succeeded. Stop the failed
                    // TAP attempt and compensate with the last completed payload;
                    // flipping a Vue switch alone cannot undo DNS/rule changes.
                    await vm.killSpawned(vm.tun2socks);
                    vm.tun2socks = null;
                    const failedCleanup =
                        typeof vm.clashApi.isReady === "function"
                            ? await prepareDisconnectCleanup({
                                  api: vm.clashApi,
                                  settings: vm.settings,
                                  disconnecting: true,
                                  scope: "tunnel",
                                  includeSocks: vm.isSystemProxyOn !== true,
                                  onError: () => dependencies.onDisconnectCleanupError?.()
                              })
                            : async () => {
                                  /* Without a ready controller no connection snapshot exists to clean up. */
                              };
                    if (!previousPolicy?.submitted) throw Error(labels.tapNoPreviousConfiguration());
                    const hasProviders = ["proxy-providers", "rule-providers"].some(
                        (key) => Object.keys(previousPolicy.config[key] || {}).length > 0
                    );
                    const rollback = await vm.clashApi.putConfig(
                        { payload: previousPolicy.submitted },
                        { validateStatus: () => true, timeout: configApplyTimeout({ hasProviders }) }
                    );
                    if (rollback.status !== 204) throw Error(labels.profileSwitchStatus({ status: rollback.status }));
                    restored = true;
                    this.#acceptedTap = previousPolicy;
                    vm.setCurrentProfilePayload({ payload: previousPolicy.config });
                    vm.setMenuItems({ items: previousMenu });
                    if (
                        previousPolicy.mode &&
                        vm.switchMode &&
                        (await vm.switchMode(previousPolicy.mode, false)) === false
                    ) {
                        throw Error(labels.failedConnectCore());
                    }
                    await failedCleanup(true);
                    if (previousPolicy.tapActive && isCurrent())
                        await vm.spawnTun2socks({
                            isCurrent,
                            signal: request.controller.signal,
                            allowMulticast: previousPolicy.tapAllowMulticast === true
                        });
                    this.#applied = {
                        ...(previous || previousPolicy),
                        tapActive: !!vm.tun2socks,
                        tunnelActive: !!(previousPolicy.config.tun?.enable || vm.tun2socks)
                    };
                    return {
                        ...result,
                        rolledBack: true,
                        actualState: previousPolicy,
                        restoredProfileTime: previousPolicy.profileTime
                    };
                } catch (error) {
                    return {
                        ...result,
                        rolledBack: restored,
                        actualState: restored ? previousPolicy : state,
                        ...(restored ? { restoredProfileTime: previousPolicy?.profileTime } : {}),
                        message: `${result.message}\n\n${labels.tapRollbackFailed({ reason: error instanceof Error ? error.message : String(error) })}`
                    };
                }
            }
            return result;
        };
        const result = (predecessor?.result || Promise.resolve()).then(run, run);
        request.result = result;
        this.#pending = request;
        trackProfileRefresh(vm.clashApi, result);
        return result;
    }

    /** @param {import("./refresh-types").TapSetup} dependencies @param {boolean} [installed] */
    async refreshTapAfterSetup({ hasTap, connectedStatus, getLanguage = () => createTranslator(1) }, installed) {
        const vm = this.#view;
        this.#setupController?.abort();
        const controller = new AbortController();
        this.#setupController = controller;
        const generation = this.#generation;
        const current = () => generation === this.#generation && !controller.signal.aborted;
        // The driver did not change the core configuration. Reuse the policy the
        // core already accepted instead of re-downloading Providers or rerunning JS.
        await vm.killSpawned(vm.tun2socks);
        vm.tun2socks = null;
        if (!current()) return { success: false, superseded: true };
        const previous = this.#applied;
        if (previous)
            this.#applied = { ...previous, tapActive: false, tunnelActive: !!vm.currentProfilePayload?.tun?.enable };
        const policy = this.#acceptedTap;
        const updateCompletedTap = () => {
            const completedPolicy = this.#completed;
            if (completedPolicy && completedPolicy.config === policy?.config) {
                this.#completed = { ...completedPolicy, tapActive: !!vm.tun2socks };
            }
        };
        updateCompletedTap();
        if (installed === false || !policy || vm.clashStatus !== connectedStatus) return { success: true };
        if (
            policy.tun !== (vm.isTunEnable === true) ||
            policy.mixin !== (vm.isMixinEnable === true) ||
            policy.tapMode !== resolveTapMode(vm.settings) ||
            policy.tapAllowMulticast !== (vm.settings.tapAllowMulticast === true)
        )
            return { success: false, message: "TAP policy changed; apply the current profile before starting TAP." };
        const eligible =
            allowsLegacyTap(vm.settings, policy.authorized) &&
            !policy.config.tun?.enable &&
            isTapDns(policy.config.dns);
        if (!eligible) return { success: true };
        if (installed === undefined) {
            const actual = await hasTap();
            if (!current()) return { success: false, superseded: true };
            if (actual === false) return { success: true };
            if (actual !== true) return { success: false, message: getLanguage().tapStatusUnknown() };
        }
        if (!policy.config["interface-name"] && !policy.config.tun?.["auto-detect-interface"]) {
            return {
                success: false,
                message:
                    "TAP is installed, but no upstream interface was available when the core configuration was applied. Connect to a network and apply the profile again."
            };
        }
        await vm.spawnTun2socks({
            isCurrent: () => current() && this.#acceptedTap === policy && !vm.isCoreRestarting,
            signal: controller.signal,
            allowMulticast: policy.tapAllowMulticast === true
        });
        if (previous)
            this.#applied = {
                ...previous,
                tapActive: !!vm.tun2socks,
                tunnelActive: !!(policy.config.tun?.enable || vm.tun2socks)
            };
        updateCompletedTap();
        return { success: true };
    }
}

class ProfileRefreshSessions {
    /** @type {WeakMap<import("./refresh-types").RefreshView,ProfileRefreshSession>} */
    #sessions = new WeakMap();
    /** @param {import("./refresh-types").RefreshView} view */
    forView(view) {
        let session = this.#sessions.get(view);
        if (!session) {
            session = new ProfileRefreshSession(view);
            this.#sessions.set(view, session);
        }
        return session;
    }
    /** @param {import("./refresh-types").RefreshView} view */
    invalidate(view) {
        this.#sessions.get(view)?.invalidate();
    }
}
const sessions = new ProfileRefreshSessions();
/** @param {import("./refresh-types").RefreshView} view @param {import("./refresh-types").RefreshDependencies} dependencies */
function refreshProfile(view, dependencies) {
    return sessions.forView(view).refresh(dependencies);
}
/** @param {import("./refresh-types").RefreshView} view */
function invalidateProfileRefresh(view) {
    sessions.invalidate(view);
}
/** @param {import("./refresh-types").RefreshView} view @param {import("./refresh-types").TapSetup} dependencies @param {boolean} [installed] */
function refreshTapAfterSetup(view, dependencies, installed) {
    return sessions.forView(view).refreshTapAfterSetup(dependencies, installed);
}

module.exports = { ProfileRefreshSession, refreshProfile, invalidateProfileRefresh, refreshTapAfterSetup };
