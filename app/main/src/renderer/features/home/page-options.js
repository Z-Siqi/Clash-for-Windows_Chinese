// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");

const { createHomeOperationMethods } = require("./operation-workflow");
const { createHomeWorkflowCapabilities } = require("./workflow-capabilities");
const { createProfileMethods } = require("./profile-methods");
const { createCoreMethods } = require("./core-methods");
const { createProfileWatchOptions } = require("./profile-watch-options");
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
 * net: {isIP: (address: string) => number | boolean},
 * runMacCommand: import("./mac-dns-client").MacDnsDependencies["runMacCommand"],
 * createTunRuntime: () => ReturnType<typeof import("../../core/native/tun-client").createTunClient>,
 * createClashCoreRuntime: () => import("./core-run-controller").CoreTransport,
 * createRendererConfiguration: (view: HomeConfigurationHost) => HomeConfigurationRuntime,
 * refreshRendererProfile: (view: import("./page-views").HomePageView, dependencies: HomeRefreshDependencies) => Promise<unknown>,
 * refreshTapRuntime: (view: import("./page-views").HomePageView, installed?: boolean) => Promise<unknown>,
 * persistSelection: (dependencies: {
 *   getProfiles: () => import("../../../shared/core/ipc/contracts").ProfileList,
 *   clashApi: import("./page-views").HomePageView["clashApi"],
 *   changeProfile: (payload: {index: number, profile: import("../../../shared/core/ipc/contracts").ProfileEntry}) => Promise<unknown>
 * }) => Promise<void>,
 * invalidateRendererProfile?: (view: import("./page-views").HomePageView) => void,
 * openCoreLog: (folder: boolean) => unknown,
 * startUserProcesses: () => Promise<unknown>,
 * prepareMixin: (settings: {mixinType?: unknown, mixinText?: unknown, mixinCode?: unknown}) => Promise<unknown>,
 * profileNetworkEffects: {hasTap: () => Promise<boolean>, renewDhcp: () => Promise<unknown>, invalidateTap?: () => void},
 * runMixin: (payload: unknown) => Promise<unknown>,
 * hash: (value: string) => string,
 * yaml: typeof import("yaml"),
 * httpClient: typeof import("axios").default
 * }} HomePageDependencies
 */
/**
 * @typedef {object} HomeRefreshDependencies
 * @property {NodeJS.Platform} platform
 * @property {HomePageDependencies["yaml"]} yaml
 * @property {HomePageDependencies["hash"]} hash
 * @property {(addresses: string[]) => Promise<unknown>} setDns
 * @property {() => Promise<number>} getPort
 * @property {HomePageDependencies["getLanguage"]} getLanguage
 * @property {HomePageDependencies["profileNetworkEffects"]} profileNetworkEffects
 * @property {HomePageDependencies["runMixin"]} runMixin
 * @property {HomePageDependencies["profileFiles"]["readProfile"]} readProfileSource
 * @property {() => void} onDisconnectCleanupError
 * @property {(stage: string, milliseconds: number) => void} onTiming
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
        net,
        runMacCommand,
        getLanguage,
        persistSelection,
        isWindows
    } = dependencies;
    const { setDns, getDns } = createMacDnsHelpers({ runMacCommand, net });
    const showPacFeedback = createPacFeedback({ getLanguage, showMessageBox });
    const stateOptions = createHomeStateOptions({ getLanguage, connectionStatus });
    const storeBindings = createHomeStoreBindings(Vuex);
    /** @type {WeakMap<import("./home-runtime").HomeRuntimeHost, HomeRuntime>} */
    const runtimes = new WeakMap();
    /** @param {import("./home-runtime").HomeRuntimeHost} home */
    function runtime(home) {
        if (!runtimes.has(home))
            runtimes.set(
                home,
                new HomeRuntime(home, createHomeRuntimeDependencies(dependencies, { getDns, setDns, showPacFeedback }))
            );
        return /** @type {HomeRuntime} */ (runtimes.get(home));
    }
    const desktopWatches = createDesktopWatchOptions(
        (home) => runtime(/** @type {import("./home-runtime").HomeRuntimeHost} */ (home)).desktopObservers
    );
    const profileWatches = createProfileWatchOptions(
        (home) => runtime(/** @type {import("./home-runtime").HomeRuntimeHost} */ (home)).observers
    );

    return {
        name: "landing-page",
        components,
        /** @this {import("./page-views").HomePageView} */
        provide() {
            return createHomeWorkflowCapabilities(this);
        },
        /** @this {import("./page-views").HomePageView} */
        beforeUnmount() {
            dependencies.invalidateRendererProfile?.(this);
            runtime(this).dispose();
        },
        data: stateOptions.data,
        watch: {
            ...desktopWatches,
            ...createShortcutWatchOptions(electron, notify),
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
            ...createHomeOperationMethods({ electron, getLanguage, notify, prepareMixin: dependencies.prepareMixin }),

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
            persistSelectedProxy() {
                return persistSelection({
                    getProfiles: () => this.pfs,
                    clashApi: this.clashApi,
                    changeProfile: (payload) => this.changeProfile(payload)
                });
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
            async switchMode(/** @type {string} */ mode) {
                const result = await this.setMode({ mode });
                await this.$nextTick?.();
                // Hold the operation through optional connection cleanup and the
                // saved profile mode, not just the controller's PATCH response.
                await this.modeChangeTask;
                return result;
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
                await this.killClashCore().catch(() => {
                    /* Window teardown must continue when the core is already stopped. */
                });
                await this.resetDNS();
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
