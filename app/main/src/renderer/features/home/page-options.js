// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");

const { createHomeOperationMethods, captureModeTarget } = require("./operation-workflow");
const { createHomeWorkflowCapabilities } = require("./workflow-capabilities");
const { createProfileMethods } = require("./profile-methods");
const { createCoreMethods } = require("./core-methods");
const { createProfileWatchOptions } = require("./profile-watch-options");
const { canSavePreferences } = require("./profile-observers-adapter");
const { createShortcutWatchOptions } = require("./shortcut-adapter");
const { HomeRuntime } = require("./home-runtime");
const { createMacDnsHelpers } = require("./mac-dns-client");
const { createHomeRuntimeDependencies } = require("./runtime-composition");
const { createHomeRuntimeMethods } = require("./page-runtime-methods");
const { createDesktopWatchOptions } = require("./desktop-observers-adapter");
const { createHomeStateOptions } = require("./page-state-options");
const { createHomeStoreBindings } = require("./page-store-bindings");

const { createPacFeedback } = require("./pac-feedback");
const { supportsScriptMode } = require("../../../shared/core/clash-core/core-capabilities");

/**
 * @typedef {object} HomeConfigurationHost
 * @property {string} clashPath
 * @property {string} profilesPath
 * @property {boolean} devMode
 * @property {(update: {data: Record<string, unknown>}) => void} setConfData
 * @property {(update: {error: string}) => void} appendError
 */
/**
 * @typedef {object} HomeConfigurationRuntime
 * @property {() => Promise<unknown>} load
 * @property {() => Promise<unknown>} initialize
 * @property {() => Promise<import("./profile-startup").PreparedProfiles | undefined>} initializeProfiles
 * @property {(lightweight: boolean) => Promise<unknown>} randomizePorts
 */
/**
 * @typedef {import("./runtime-composition").HomeCompositionDependencies & {
 * Vuex: typeof import("vuex"),
 * components: Record<string, import("vue").Component>,
 * keys: {MENU_ITEM_ORDER: string, IS_PIN_ENABLED: string},
 * showMessageBox: (options: Partial<import("electron").MessageBoxOptions>) => Promise<{response: number}>,
 * macDns: import("../../core/native/native-admin-client").DnsOperations,
 * createTunRuntime: () => ReturnType<typeof import("../../core/native/tun-client").createTunClient>,
 * createClashCoreRuntime: () => import("./core-run-controller").CoreTransport,
 * createRendererConfiguration: (view: HomeConfigurationHost) => HomeConfigurationRuntime,
 * refreshRendererProfile: (view: import("./page-views").HomePageView, dependencies: HomeRefreshDependencies) => Promise<unknown>,
 * refreshTapRuntime: (view: import("./page-views").HomePageView, request: {installed?:boolean,rebind?:boolean,current:()=>boolean}) => Promise<{success:boolean, superseded?:boolean}>,
 * saveProxyGroupSelection: (dependencies: {
 *   getProfiles: () => import("../../../shared/core/ipc/contracts").ProfileList,
 *   clashApi: import("./page-views").HomePageView["clashApi"],
 *   choice?: {name:string,now:string},
 *   activation: () => import("./page-views").HomePageView["profileActivation"],
 *   current: () => boolean,
 *   saveSelected: (selected: {name?:string,now?:string}[]) => Promise<unknown>
 * }) => Promise<boolean|void>,
 * pendingProxySelectionTime: (api: object, capture?:(changes:ReadonlyMap<string,string>)=>void) => string|undefined,
 * invalidateRendererProfile?: (view: import("./page-views").HomePageView) => void,
 * reviewPendingProfile: (view: import("./page-views").HomePageView, readFailure:string, network:boolean, matchesDownload?:import("../../../shared/core/network/profile-refresh-state").ProfileCandidate["matchesDownload"],current?:()=>boolean,reviewFile?:HomePageDependencies["profileFiles"]["reviewProfile"]) => Promise<"reload"|"verified"|"deferred"|"different">|undefined,
 * verifyProfileSource: (view: import("./page-views").HomePageView,time:string,read:HomeRefreshDependencies["readProfileSource"]) => Promise<false|string>,
 * recheckRunningProfile: (view: import("./page-views").HomePageView,read:HomeRefreshDependencies["readProfileSource"],review:{current:()=>boolean,message:string}) => Promise<void>,
 * openCoreLog: (folder: boolean) => unknown,
 * startUserProcesses: () => Promise<unknown>,
 * prepareMixin: (settings: {mixinType?: unknown, mixinText?: unknown, mixinCode?: unknown}) => Promise<unknown>,
 * profileNetworkEffects: {hasTap: () => Promise<boolean|null>, renewDhcp: () => Promise<unknown>, invalidateTap?: () => void},
 * runMixin: (payload: unknown) => Promise<unknown>,
 * verifySavedMixin: (code: string) => Promise<boolean>,
 * hash: (value: string) => string,
 * yaml: typeof import("yaml"),
 * httpClient: typeof import("axios").default
 * }} HomePageDependencies
 */
/**
 * @typedef {object} HomeRefreshDependencies
 * @property {import("../../../shared/core/network/profile-refresh-state").ProfileCandidate} [candidate]
 * @property {string} [pendingProxySelectionTime]
 * @property {ReadonlyMap<string,string>} [pendingProxyChoices]
 * @property {()=>{enabled:boolean}|undefined} [wifiTun]
 * @property {NodeJS.Platform} platform
 * @property {HomePageDependencies["yaml"]} yaml
 * @property {HomePageDependencies["hash"]} hash
 * @property {(addresses: string[],current?:()=>boolean) => Promise<unknown>} setDns
 * @property {() => Promise<number>} getPort
 * @property {HomePageDependencies["getLanguage"]} getLanguage
 * @property {HomePageDependencies["profileNetworkEffects"]} profileNetworkEffects
 * @property {HomePageDependencies["runMixin"]} runMixin
 * @property {HomePageDependencies["profileFiles"]["readProfile"]} readProfileSource
 * @property {{load: HomePageDependencies["profileFiles"]["loadAsync"], sleep: HomePageDependencies["sleep"], verifyMixin: HomePageDependencies["verifySavedMixin"], current: () => boolean}} [savedRetry]
 * @property {{load: HomePageDependencies["profileFiles"]["loadAsync"], sleep: HomePageDependencies["sleep"]}} [disableStartupTun]
 * @property {() => void} onDisconnectCleanupError
 * @property {(stage: string, milliseconds: number) => void} onTiming
 * @property {(code: unknown) => void} onUnconfirmedPut
 * @property {{axios: HomePageDependencies["httpClient"], yaml: HomePageDependencies["yaml"], notify: (title: string, body?: string, silent?: boolean) => unknown}} mixinHelpers
 * @property {{tunInterface: string, tapInterface: string}} messages
 */
/** @param {HomePageDependencies} dependencies */
function createHomePageOptions(dependencies) {
    const {
        Vuex,
        components,
        connectionStatus,
        proxyStatus,
        electron,
        logger,
        notify,
        showMessageBox,
        macDns,
        getLanguage,
        saveProxyGroupSelection,
        isWindows
    } = dependencies;
    const { setDns, getDns, restoreDns, hasDnsChange } = createMacDnsHelpers(macDns);
    const showPacFeedback = createPacFeedback({ getLanguage, showMessageBox });
    const stateOptions = createHomeStateOptions({ getLanguage, connectionStatus });
    const storeBindings = createHomeStoreBindings(Vuex);
    /** @type {WeakMap<import("./home-runtime").HomeRuntimeHost, HomeRuntime>} */
    const runtimes = new WeakMap();
    /** @param {import("./home-runtime").HomeRuntimeHost} home */
    function runtime(home) {
        const existing = runtimes.get(home);
        if (existing) return existing;
        const owner = new HomeRuntime(
            home,
            createHomeRuntimeDependencies(dependencies, { getDns, restoreDns, hasDnsChange, showPacFeedback })
        );
        runtimes.set(home, owner);
        return owner;
    }
    const desktopWatches = createDesktopWatchOptions(
        (home) => runtime(/** @type {import("./home-runtime").HomeRuntimeHost} */ (home)).desktopObservers
    );
    const profileWatches = createProfileWatchOptions(
        (home) => runtime(/** @type {import("./home-runtime").HomeRuntimeHost} */ (home)).observers,
        dependencies
    );

    return {
        name: "landing-page",
        components,
        /** @this {import("./page-views").HomePageView} */
        provide() {
            return createHomeWorkflowCapabilities(this, () => runtime(this).observers.wakePending);
        },
        /** @this {import("./page-views").HomePageView} */
        beforeUnmount() {
            dependencies.invalidateRendererProfile?.(this);
            runtime(this).dispose();
        },
        data: stateOptions.data,
        watch: {
            ...desktopWatches,
            ...createShortcutWatchOptions(electron, notify, dependencies.getLanguage),
            ...profileWatches,
            // Both owners observe controller changes; a spread would silently
            // replace native connection publication with the profile observer.
            controllerPort: [desktopWatches.controllerPort, profileWatches.controllerPort]
        },
        computed: { ...storeBindings.computed, ...stateOptions.computed },
        methods: {
            ...storeBindings.methods,
            ...createHomeRuntimeMethods(runtime),
            ...createProfileMethods(dependencies, runtime, setDns),
            ...createCoreMethods(dependencies),
            ...createHomeOperationMethods({
                electron,
                getLanguage,
                notify,
                prepareMixin: dependencies.prepareMixin,
                onIdle: (home) => {
                    const owner = runtimes.get(/** @type {import("./page-views").HomePageView} */ (home));
                    if (owner?.startup.awaitingConnection && owner.home.clashStatus === connectionStatus.CONNECTED)
                        owner.events.dispatch(() => owner.resumeStartup(true));
                }
            }),

            /** @this {import("./page-views").HomePageView} */
            async breakConnections(/** @type {string} */ proxyName) {
                const mode = this.settings.connProxy ?? 0;
                if (mode === 1) {
                    const response = await this.clashApi.getConnections();
                    if (response.status !== 200) return;
                    const connections = response.data.connections;
                    if (!Array.isArray(connections)) return;
                    for (const connection of connections) {
                        if (
                            connection &&
                            typeof connection === "object" &&
                            typeof connection.id === "string" &&
                            Array.isArray(connection.chains) &&
                            connection.chains.includes(proxyName)
                        )
                            await this.clashApi.closeConnection(connection.id);
                    }
                } else if (mode === 2) {
                    await this.clashApi.closeConnections();
                }
            },
            /** @this {import("./page-views").HomePageView} */
            async persistSelectedProxy(
                /** @type {string|undefined} */ group = undefined,
                /** @type {string|undefined} */ node = undefined
            ) {
                const { clashApi, profilesPath, profileApplyRevision, coreRunRevision } = this;
                const { time, url, headers } = this.pfs.files[this.pfs.index] || {};
                const current = () =>
                    !this.stopping &&
                    canSavePreferences(this, time) &&
                    !this.profileApplyCount &&
                    this.clashApi === clashApi &&
                    this.profilesPath === profilesPath &&
                    this.coreRunRevision === coreRunRevision &&
                    this.profileApplyRevision === profileApplyRevision &&
                    this.pfs.files[this.pfs.index]?.time === time &&
                    this.pfs.files[this.pfs.index]?.url === url &&
                    (this.pfs.files[this.pfs.index]?.headers ?? "") === (headers ?? "");
                if (!time || !current()) return;
                const saved = await saveProxyGroupSelection({
                    getProfiles: () => this.pfs,
                    clashApi,
                    choice: group && node !== undefined ? { name: group, now: node } : undefined,
                    activation: () => this.profileActivation,
                    current,
                    saveSelected: async (selected) =>
                        current() && this.patchProfile({ time, patch: { selected }, current })
                });
                if (saved === false && current())
                    notify(getLanguage().error(), getLanguage().profileProxyUnsaved(), { silent: false });
            },
            /** @this {import("./page-views").HomePageView} */
            runTrayScript() {
                this.settings.trayScriptManualRunTime = Date.now();
            },

            /** @this {import("./page-views").HomePageView} */
            updateTrayIcon() {
                if (!isWindows()) return;
                const icon = this.$getTrayIcon(this.status === proxyStatus.SYSTEM_PROXY, this.mode);
                electron.ipcRenderer.send(IPC_CHANNELS.STATUS_CHANGED, icon);
            },

            /** @this {import("./page-views").HomePageView} */
            setFont(/** @type {string | undefined} */ value) {
                document.body.style.fontFamily =
                    value || '"Microsoft Yahei", "PingFang SC", "system-ui", 微软雅黑, "TwemojiMozilla"';
            },
            /** @this {import("./page-views").HomePageView} */
            async finishStartup() {
                this.isInitializing = false;
                this.setIsLaunching({ isLaunching: false });
                runtime(this).coordination.finish(this, {
                    success: false,
                    message: getLanguage().clashCoreFailedStartup()
                });
                await this.checkMixedPortConflict();
            },
            /** @this {import("./page-views").HomePageView} */
            async switchMode(/** @type {string} */ mode, persist = true) {
                // Settings and compatibility changes can call this directly,
                // outside the tray and proxy page's operation lock.
                if (this.modeWritePending || (persist && this.profileApplyCount)) return false;
                const { current, time, selected } = captureModeTarget(this, persist);
                const previousTask = this.modeChangeTask;
                this.modeWritePending = true;
                if (!persist) this.applyingProfileMode = true;
                try {
                    const result = await this.setMode({ mode, current });
                    await this.$nextTick?.();
                    if (!current() || result === false) return false;
                    if (persist && this.mode && time && !canSavePreferences(this, time))
                        throw Error(getLanguage().profileModeUnassigned());
                    // Vue does not notify the watcher when the confirmed mode
                    // stays the same. Retry a failed preference, not an old task.
                    if (this.modeChangeTask !== previousTask) {
                        if ((await this.modeChangeTask) === false && current())
                            throw Error(getLanguage().profileModeUnsaved());
                    } else if (persist && time && this.mode && selected()?.mode !== this.mode) {
                        try {
                            if (
                                (await this.patchProfile({
                                    time,
                                    patch: { mode: this.mode },
                                    current: () => current() && canSavePreferences(this, time)
                                })) === false
                            )
                                throw Error();
                        } catch {
                            throw Error(getLanguage().profileModeUnsaved());
                        }
                    }
                    return current() ? result : false;
                } finally {
                    this.modeWritePending = false;
                    if (!persist) this.applyingProfileMode = false;
                }
            },
            /** @this {import("./page-views").HomePageView} */
            showLogsFolder(openFolder = false) {
                if (!this.clashPath || !/\.log$/.test(this.logFilePath)) return;
                return dependencies.openCoreLog(openFolder);
            },
            /** @this {import("./page-views").HomePageView} */
            open(/** @type {string} */ url) {
                electron.shell.openExternal(url);
            },
            /** @this {import("./page-views").HomePageView} */
            async startUserProcesses() {
                if (this.confData) await dependencies.startUserProcesses();
            },

            /** @this {import("./page-views").HomePageView} */
            rebindScriptModeShortcut(
                /** @type {string | undefined} */ shortcut,
                /** @type {string | undefined} */ previousShortcut
            ) {
                return this.rebindShortcut(
                    supportsScriptMode(this.settings.proxyCore) ? shortcut : "",
                    previousShortcut,
                    () => this.requestRoutingMode("script"),
                    "shortcutScriptMode"
                );
            },

            /** @this {import("./page-views").HomePageView} */
            async quit() {
                logger.info(getLanguage().appExiting());
                this.invalidateProfileRefresh();
                if (this.isInitializing) runtime(this).coordination.finish(this, { success: false, message: null });
                await this.killClashCore().catch(() => {
                    /* Window teardown must continue when the core is already stopped. */
                });
                try {
                    if ((await this.resetDNS()) === false)
                        notify(getLanguage().error(), getLanguage().profileDnsFailed(), { silent: false });
                } catch {
                    // Notification failure must not skip proxy cleanup or the exit acknowledgement.
                    logger.warn("Could not confirm DNS cleanup on exit");
                }
                try {
                    if (this.isSystemProxyOn) await this.$setSystemProxy(false, this.confData);
                } finally {
                    electron.ipcRenderer.send(IPC_CHANNELS.CLEANUP_DONE);
                }
            }
        },
        /** @this {import("./page-views").HomePageView} */
        mounted() {
            runtime(this).desktop.network();
        },
        /** @this {import("./page-views").HomePageView} */
        beforeMount() {
            return runtime(this).startup.run();
        }
    };
}

module.exports = { createMacDnsHelpers, createHomePageOptions };
