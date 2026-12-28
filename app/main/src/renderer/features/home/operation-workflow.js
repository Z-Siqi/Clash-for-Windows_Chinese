// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");

const { TAP_MODES, resolveTapMode } = require("../../../shared/core/network/legacy-tap-policy");
const { waitForProfileRefresh } = require("../../../shared/core/network/profile-refresh-state");

/** @typedef {{tun?:boolean,mixin?:boolean,tapMode?:string,tapAllowMulticast?:boolean}} AppliedState */
/**
 * @typedef {object} HomeView
 * @property {boolean} proxyBusy
 * @property {string} proxyOperation
 * @property {unknown} proxyTarget
 * @property {unknown} proxyRequestId
 * @property {boolean} [stopping]
 * @property {boolean} isTunEnable
 * @property {boolean} isMixinEnable
 * @property {boolean} isSystemProxyOn
 * @property {{legacyTapMode?:string,legacyTapEnabled?:boolean,tapAllowMulticast?:boolean,mixinType?:unknown,mixinText?:unknown,mixinCode?:unknown}} settings
 * @property {unknown} confData
 * @property {object} clashApi
 * @property {string} [profilesPath]
 * @property {{index:number,files?: {time?:string,url?:unknown,headers?:unknown,mode?:string}[]}} [profiles]
 * @property {number} [profileApplyCount]
 * @property {number} [profileApplyRevision]
 * @property {number} [coreRunRevision]
 * @property {import("../../../shared/core/network/profile-refresh-state").ProfileActivation|null} [profileActivation]
 * @property {(options:import("./profile-methods").ProfileRefreshOptions)=>Promise<unknown>} refreshProfile
 * @property {boolean} [restoringAppliedProfileState]
 * @property {{commit:(name:string,payload:object)=>void}} [$store]
 * @property {(options:{title:string,content:string})=>Promise<unknown>} [$alert]
 * @property {()=>Promise<unknown>} $nextTick
 * @property {(enabled:boolean,config:unknown)=>Promise<boolean>} $setSystemProxy
 * @property {()=>Promise<unknown>} [flushSettings]
 * @property {(value:{isOn:boolean})=>void} setIsSystemProxyOn
 * @property {(value:{isTun:boolean})=>void} changeIsTunEnable
 * @property {(value:{isMixin:boolean})=>void} changeIsMixinEnable
 * @property {(value:{obj:object})=>Promise<unknown>} patchSettings
 * @property {(mode:string)=>Promise<boolean|void>} switchMode
 * @property {()=>void} publishProxyState
 * @property {(id?:unknown)=>void} publishProxyOperation
 * @property {(name:string,action:()=>Promise<unknown>,target?:unknown,id?:unknown)=>Promise<unknown>} runProxyOperation
 * @property {(state:AppliedState)=>Promise<void>} restoreAppliedProfileState
 */

/** @param {Pick<HomeView,"clashApi"|"profilesPath"|"profiles"|"profileApplyCount"|"profileApplyRevision"|"coreRunRevision"|"stopping">} home @param {boolean} persist */
function captureModeTarget(home, persist) {
    const { clashApi, profilesPath, profileApplyRevision, coreRunRevision } = home;
    const selected = () => home.profiles?.files?.[home.profiles.index];
    const { time, url } = selected() || {};
    const current = () =>
        !home.stopping &&
        (!persist || (!home.profileApplyCount && selected()?.time === time && selected()?.url === url)) &&
        home.clashApi === clashApi &&
        home.profilesPath === profilesPath &&
        home.coreRunRevision === coreRunRevision &&
        home.profileApplyRevision === profileApplyRevision;
    return { current, time, selected };
}

/** @param {unknown} value @returns {{success?: boolean, message?: string, actualState?: AppliedState, superseded:boolean,coreState?:unknown,retryStartupTun:boolean} | undefined} */
function refreshOutcome(value) {
    if (!value || typeof value !== "object") return undefined;
    const success = "success" in value && typeof value.success === "boolean" ? value.success : undefined;
    const message = "message" in value && typeof value.message === "string" ? value.message : undefined;
    const raw = "actualState" in value ? value.actualState : undefined;
    let actualState;
    if (raw && typeof raw === "object") {
        actualState = {
            tun: "tun" in raw && raw.tun === true,
            mixin: "mixin" in raw && raw.mixin === true,
            tapMode: "tapMode" in raw && typeof raw.tapMode === "string" ? raw.tapMode : undefined,
            tapAllowMulticast:
                "tapAllowMulticast" in raw && typeof raw.tapAllowMulticast === "boolean"
                    ? raw.tapAllowMulticast
                    : undefined
        };
    }
    return {
        success,
        message,
        actualState,
        retryStartupTun: "retryStartupTun" in value && value.retryStartupTun === true,
        superseded: "superseded" in value && value.superseded === true,
        coreState: "coreState" in value ? value.coreState : undefined
    };
}

// One owner serializes UI/tray operations and restores confirmed state on failure.
/**
 * @param {{
 * electron:{ipcRenderer:Pick<import("../../../shared/core/ipc/contracts").RendererIpc,"send">},
 * getLanguage:()=>Pick<import("../../../shared/core/i18n/language").TranslationClient,
 * "mixin"|"tapAdapter"|"trayProxyMode"|"profiles"|"sysProxy"|"failedConnectCore"|"profileTunRetry"|"profileTunReview">,
 * notify:(title:string,message:string,options:{silent:boolean})=>void,
 * prepareMixin:(settings:HomeView["settings"])=>Promise<unknown>,
 * onIdle?:(home:HomeView)=>void
 * }} dependencies
 */
function createHomeOperationMethods({ electron, getLanguage, notify, prepareMixin, onIdle }) {
    class HomeOperations {
        #view;
        /** @param {HomeView} view */
        constructor(view) {
            this.#view = view;
        }
        /** @param {unknown} [requestId] */
        publishProxyOperation(requestId = this.#view.proxyRequestId) {
            const state = {
                busy: this.#view.proxyBusy,
                operation: this.#view.proxyOperation,
                target: this.#view.proxyTarget,
                requestId
            };
            this.#view.$store?.commit("SET_PROXY_OPERATION_STATE", { state });
            electron.ipcRenderer.send(IPC_CHANNELS.PROXY_OPERATION_STATE, state);
        }

        publishProxyState() {
            electron.ipcRenderer.send(IPC_CHANNELS.TUN_CHANGED, this.#view.isTunEnable);
            electron.ipcRenderer.send(IPC_CHANNELS.MIXIN_CHANGED, this.#view.isMixinEnable);
            electron.ipcRenderer.send(IPC_CHANNELS.SYSTEM_PROXY_CHANGED, this.#view.isSystemProxyOn);
        }

        /** @param {string} name @param {()=>Promise<unknown>} action @param {unknown} [target] @param {unknown} [requestId] */
        async runProxyOperation(name, action, target = null, requestId = null) {
            if (this.#view.proxyBusy) {
                this.#view.publishProxyState();
                this.#view.publishProxyOperation(requestId);
                return false;
            }
            this.#view.proxyOperation = name;
            this.#view.proxyTarget = target;
            this.#view.proxyRequestId = requestId;
            this.#view.publishProxyOperation();
            try {
                if (this.#view.stopping) return false;
                return await action();
            } catch (error) {
                if (this.#view.stopping) return false;
                const title =
                    name === "tun"
                        ? "TUN Mode"
                        : name === "mixin"
                          ? getLanguage().mixin()
                          : name === "tap"
                            ? getLanguage().tapAdapter()
                            : name === "mode"
                              ? getLanguage().trayProxyMode()
                              : name === "profile"
                                ? getLanguage().profiles()
                                : getLanguage().sysProxy();
                // A failed explicit action must remain visible with notifications disabled.
                if (this.#view.$alert) {
                    try {
                        await this.#view.$alert({
                            title,
                            content: error instanceof Error ? error.message : String(error)
                        });
                    } catch (_dismissed) {
                        /* The operation failure was already shown; dismissing its alert is expected. */
                    }
                } else notify(title, error instanceof Error ? error.message : String(error), { silent: false });
                return false;
            } finally {
                this.#view.proxyOperation = "";
                this.#view.proxyTarget = null;
                if (!this.#view.stopping) {
                    this.#view.publishProxyState();
                    this.#view.publishProxyOperation();
                }
                this.#view.proxyRequestId = null;
                if (!this.#view.stopping) onIdle?.(this.#view);
            }
        }

        /** @param {boolean} enabled @param {unknown} [requestId] */
        requestSystemProxy(enabled, requestId = null) {
            return this.#view.runProxyOperation(
                "system",
                async () => {
                    if (this.#view.flushSettings) await this.#view.flushSettings();
                    if (this.#view.stopping) return false;
                    const success = await this.#view.$setSystemProxy(enabled, this.#view.confData);
                    if (success) this.#view.setIsSystemProxyOn({ isOn: enabled });
                    return success;
                },
                enabled,
                requestId
            );
        }

        /** @param {()=>Promise<unknown>} action */
        requestProfileSelection(action) {
            return this.#view.runProxyOperation("profile", action);
        }

        /** @param {string} kind @param {boolean|string} enabled @param {unknown} [requestId] */
        requestProfileToggle(kind, enabled, requestId = null) {
            if (kind === "tap" && (typeof enabled !== "string" || !TAP_MODES.includes(enabled)))
                return Promise.resolve(false);
            if (kind === "tapMulticast" && typeof enabled !== "boolean") return Promise.resolve(false);
            return this.#view.runProxyOperation(
                kind,
                async () => {
                    const uncertain =
                        kind === "tun" && enabled === false && this.#view.profileActivation?.phase === "unknown"
                            ? this.#view.profileActivation
                            : null;
                    // Hold the immediate reservation while confirming the settings used by validation.
                    if (this.#view.flushSettings) await this.#view.flushSettings();
                    if (this.#view.stopping) return false;
                    if (kind === "mixin" && enabled) await prepareMixin(this.#view.settings);
                    if (this.#view.stopping) return false;
                    const previous =
                        kind === "tun"
                            ? this.#view.isTunEnable
                            : kind === "tap"
                              ? resolveTapMode(this.#view.settings)
                              : kind === "tapMulticast"
                                ? this.#view.settings.tapAllowMulticast === true
                                : this.#view.isMixinEnable;
                    if (previous === enabled) return true;
                    if (uncertain) {
                        // Only the explicit UI, shortcut or tray action may request this recovery.
                        // Keep the preference unchanged until the replacement PUT is accepted.
                        if (this.#view.profileActivation !== uncertain) throw Error(getLanguage().profileTunReview());
                        const outcome = refreshOutcome(await this.#view.refreshProfile({ disableStartupTun: true }));
                        if (outcome?.superseded || this.#view.stopping) return false;
                        if (outcome?.coreState === "accepted") {
                            this.#view.restoringAppliedProfileState = true;
                            try {
                                this.#view.changeIsTunEnable({ isTun: false });
                                await this.#view.$nextTick();
                            } finally {
                                this.#view.restoringAppliedProfileState = false;
                            }
                            if (outcome.success && !outcome.message) return true;
                            throw Error(outcome.message || getLanguage().failedConnectCore());
                        }
                        if (outcome?.retryStartupTun) throw Error(getLanguage().profileTunRetry());
                        throw Error([outcome?.message, getLanguage().profileTunReview()].filter(Boolean).join("\n"));
                    }
                    /** @param {boolean|string} value */
                    const commit = async (value) => {
                        if (kind === "tun") this.#view.changeIsTunEnable({ isTun: value === true });
                        else if (kind === "tap") await this.#view.patchSettings({ obj: { legacyTapMode: value } });
                        else if (kind === "tapMulticast")
                            await this.#view.patchSettings({ obj: { tapAllowMulticast: value } });
                        else this.#view.changeIsMixinEnable({ isMixin: value === true });
                    };
                    await commit(enabled);
                    // Vue watchers own the reload. Wait for their flush before observing it.
                    await this.#view.$nextTick();
                    const result = refreshOutcome(await waitForProfileRefresh(this.#view.clashApi));
                    if (result?.superseded) return false;
                    if (result?.coreState === "unknown")
                        throw new Error(result.message || getLanguage().failedConnectCore());
                    if (result?.success) return true;
                    if (result?.actualState) {
                        await this.#view.restoreAppliedProfileState(result.actualState);
                        throw new Error(result.message || getLanguage().failedConnectCore());
                    }
                    if (result?.coreState === "accepted")
                        throw new Error(result.message || getLanguage().failedConnectCore());
                    if (result?.coreState === "not-submitted" || result?.coreState === "rejected") {
                        // No accepted change to compensate. Only revert the
                        // requested preference, without another watcher PUT.
                        this.#view.restoringAppliedProfileState = true;
                        try {
                            await commit(previous);
                            await this.#view.$nextTick();
                        } finally {
                            this.#view.restoringAppliedProfileState = false;
                        }
                        throw new Error(result.message || getLanguage().failedConnectCore());
                    }
                    await commit(previous);
                    await this.#view.$nextTick();
                    const rollback = refreshOutcome(await waitForProfileRefresh(this.#view.clashApi));
                    if (!rollback?.success && rollback?.actualState)
                        await this.#view.restoreAppliedProfileState(rollback.actualState);
                    throw new Error(result?.message || getLanguage().failedConnectCore());
                },
                enabled,
                requestId
            );
        }

        /** @param {AppliedState} state */
        async restoreAppliedProfileState(state) {
            this.#view.restoringAppliedProfileState = true;
            try {
                if (state.tun !== this.#view.isTunEnable) this.#view.changeIsTunEnable({ isTun: !!state.tun });
                if (state.mixin !== this.#view.isMixinEnable)
                    this.#view.changeIsMixinEnable({ isMixin: !!state.mixin });
                if (state.tapMode && state.tapMode !== resolveTapMode(this.#view.settings))
                    await this.#view.patchSettings({ obj: { legacyTapMode: state.tapMode } });
                if (
                    typeof state.tapAllowMulticast === "boolean" &&
                    state.tapAllowMulticast !== this.#view.settings.tapAllowMulticast
                )
                    await this.#view.patchSettings({ obj: { tapAllowMulticast: state.tapAllowMulticast } });
                await this.#view.$nextTick();
            } finally {
                this.#view.restoringAppliedProfileState = false;
            }
        }

        /** @param {string} mode @param {unknown} [requestId] */
        requestRoutingMode(mode, requestId = null) {
            return this.#view.runProxyOperation(
                "mode",
                async () => {
                    const { current } = captureModeTarget(this.#view, true);
                    try {
                        if (this.#view.flushSettings) await this.#view.flushSettings();
                        if (!current()) return false;
                        if ((await this.#view.switchMode(mode)) === false)
                            throw new Error(getLanguage().failedConnectCore());
                        return current();
                    } catch (error) {
                        if (!current()) return false;
                        throw error;
                    }
                },
                mode,
                requestId
            );
        }
    }
    const owners = new WeakMap();
    /** @param {HomeView} view */
    function owner(view) {
        if (!owners.has(view)) owners.set(view, new HomeOperations(view));
        return owners.get(view);
    }
    return {
        /** @this {HomeView} @param {[requestId?:unknown]} args */
        publishProxyOperation(...args) {
            return owner(this).publishProxyOperation(...args);
        },
        /** @this {HomeView} @param {[]} args */
        publishProxyState(...args) {
            return owner(this).publishProxyState(...args);
        },
        /** @this {HomeView} @param {[name:string,action:()=>Promise<unknown>,target?:unknown,requestId?:unknown]} args */
        runProxyOperation(...args) {
            return owner(this).runProxyOperation(...args);
        },
        /** @this {HomeView} @param {[enabled:boolean,requestId?:unknown]} args */
        requestSystemProxy(...args) {
            return owner(this).requestSystemProxy(...args);
        },
        /** @this {HomeView} @param {[action:()=>Promise<unknown>]} args */
        requestProfileSelection(...args) {
            return owner(this).requestProfileSelection(...args);
        },
        /** @this {HomeView} @param {[kind:string,enabled:boolean|string,requestId?:unknown]} args */
        requestProfileToggle(...args) {
            return owner(this).requestProfileToggle(...args);
        },
        /** @this {HomeView} @param {[state:AppliedState]} args */
        restoreAppliedProfileState(...args) {
            return owner(this).restoreAppliedProfileState(...args);
        },
        /** @this {HomeView} @param {[mode:string,requestId?:unknown]} args */
        requestRoutingMode(...args) {
            return owner(this).requestRoutingMode(...args);
        }
    };
}

module.exports = { createHomeOperationMethods, captureModeTarget };
