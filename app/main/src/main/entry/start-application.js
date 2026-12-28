// @ts-check
"use strict";
const { groupQuitCleanups, registerQuitCleanup } = require("../core/native/quit-cleanup");

const { IPC_CHANNELS } = require("../../shared/core/ipc/contracts");
const { applicationDialogs, nativeDialogs } = require("../core/native/electron-bindings");
const { applicationConsole } = require("../core/native/application-console");
const { sendToRenderer } = require("../core/native/ipc-sender");

const fs = require("fs");
const os = require("os");
const path = require("path");
const axios = require("axios").default;
const electron = require("electron");

const fixShellPath = require("../features/application/fix-shell-path");
const { installApplicationMenu } = require("../features/application/install-application-menu");
const { registerAppLifecycle } = require("../features/application/register-app-lifecycle");
const { registerDownloadIpc } = require("../features/download/register-download-ipc");
const { installTouchBar } = require("../features/navigation/install-touch-bar");
const { createNetworkChangeMonitor } = require("../features/network/network-change-monitor");
const { registerWlanStatus } = require("../features/network/register-wlan-status");
const { registerNotificationIpc } = require("../features/notifications/register-notification-ipc");
const { registerPowerMonitor } = require("../features/power/register-power-monitor");
const { registerShutdownHandler } = require("../features/power/register-shutdown-handler");
const { createUnsafeUrlPolicy } = require("../features/security/unsafe-url-policy");
const { createContextMenuBuilder } = require("../features/tray/build-context-menu");
const { buildStaticTrayMenu } = require("../features/tray/build-static-tray-menu");
const { registerSpeedIndicator } = require("../features/tray/register-speed-indicator");
const { registerTrayStatusIpc } = require("../features/tray/register-tray-status-ipc");
const { createTrayIconController } = require("../features/tray/tray-icon-controller");
const { createTrayLifecycle } = require("../features/tray/tray-lifecycle");
const { createTrayState, registerTrayStateIpc } = require("../features/tray/tray-state");
const { createTrayProxyProgress } = require("../features/tray/proxy-operation-progress");
const { createMainWindow: createMainWindowShell } = require("../features/window/create-main-window");
const { registerMainWindowLifecycle } = require("../features/window/register-main-window-lifecycle");
const { registerWindowControlIpc } = require("../features/window/register-window-control-ipc");
const { createWindowBoundsNormalizer } = require("../features/window/normalize-window-bounds");
const { DashboardWindowBounds } = require("../features/window/window-bounds");
const { createShowMainWindow } = require("../features/window/show-main-window");
const { createClashApi } = require("../../shared/core/network/clash-api");
const { createClashClientRegistry } = require("../core/network/clash-client-registry");
const { registerClashClientInfo } = require("./register-clash-client-info");
const { registerApplicationCapabilities } = require("./register-application-capabilities");
const { installSandboxedRenderer } = require("./load-sandboxed-renderer");
const { resolveRuntimePaths } = require("./resolve-runtime-paths");
const { createAuthorizedIpcMain } = require("../core/native/authorized-ipc");
const { getSystemLanguage, createTranslator, initialLanguageIndex } = require("../../shared/core/i18n/language");

/** @template T @param {number} language @param {T} chinese @param {T} english */
function selectLanguage(language, chinese, english) {
    return language === 0 ? chinese : english;
}

/** @param {{mainDirname: string}} options */
async function startApplication({ mainDirname }) {
    /** @type {import("../core/native/electron-bindings").DashboardWindow|undefined} */
    let mainWindow;
    /** @type {ReturnType<typeof installSandboxedRenderer>|undefined} */
    let renderer;
    /** @type {ReturnType<typeof registerApplicationCapabilities>|undefined} */
    let nativeSession;
    /** @type {import("../features/tray/tray-lifecycle").NativeTray|null|undefined} */
    let tray;
    /** @type {ReturnType<typeof createTrayState>|undefined} */
    let trayState;
    /** @type {ReturnType<typeof registerSpeedIndicator>|undefined} */
    let speedIndicator;
    const app = /** @type {import("electron").App & {isQuiting?:boolean}} */ (electron.app);
    // PowerMonitor's native shutdown event carries preventDefault at runtime.
    const powerMonitor = /** @type {import("node:events").EventEmitter} */ (
        /** @type {unknown} */ (electron.powerMonitor)
    );
    const labels = createTranslator(
        () => trayState?.language ?? initialLanguageIndex(null, getSystemLanguage(electron.app))
    );
    const getLanguage = () => labels;
    const authorizedIpcMain = createAuthorizedIpcMain({
        ipcMain: electron.ipcMain,
        getMainWindow: () => (mainWindow && renderer?.authorizes(mainWindow.webContents) ? mainWindow : undefined),
        getIndicatorWindow: () => speedIndicator?.getWindow()
    });

    // These operations and OS event handlers must be installed before the
    // first asynchronous startup step, including the single-instance lock.
    // An embedding host may load the application after Electron is already ready.
    if (!app.isReady()) app.disableHardwareAcceleration();
    const unsafeUrlPolicy = createUnsafeUrlPolicy({ ipcMain: authorizedIpcMain, getMainWindow: () => mainWindow });
    /** @type {()=>void} */ let markInitialized = () => {
        throw Error("Application initialization barrier not installed");
    };
    const initialized = new Promise((resolve) => {
        markInitialized = () => resolve(undefined);
    });
    let shuttingDown = false;
    let windowInfrastructureInitialized = false;
    let applicationFeaturesInstalled = false;
    electron.app.on("before-quit", () => {
        if (!mainWindow || mainWindow.isDestroyed()) shuttingDown = true;
    });
    electron.app.once("will-quit", () => {
        shuttingDown = true;
    });
    const lifecycle = registerAppLifecycle({
        ipcMain: authorizedIpcMain,
        app: electron.app,
        dialog: applicationDialogs(electron.dialog),
        getLanguage,
        getMainWindow: () => mainWindow,
        createMainWindow: () => {
            return initialized.then(async () => {
                if (shuttingDown || lifecycle.closed) return;
                if (!windowInfrastructureInitialized) {
                    await windowBounds.load();
                    if (shuttingDown || lifecycle.closed) return;
                }
                groupQuitCleanups(app, () => {
                    if (!windowInfrastructureInitialized) {
                        registerShutdownHandler({
                            powerMonitor,
                            app: electron.app,
                            getMainWindow: () => mainWindow
                        });
                        windowInfrastructureInitialized = true;
                    }
                    createApplicationWindow();
                });
            });
        },
        showMainWindow: () =>
            initialized.then(() => {
                if (!shuttingDown) showMainWindow();
            }),
        initializeLogging: () => undefined,
        registerShutdown: () => undefined,
        unsafeUrlPolicy
    });
    if (lifecycle.closed) return;
    await fixShellPath();
    if (lifecycle.closed || shuttingDown) return;

    const { pathToFileURL } = require("url");
    const runtimePaths = await resolveRuntimePaths({
        fs,
        path,
        pathToFileURL,
        mainDirname
    });
    if (lifecycle.closed || shuttingDown) return;
    const staticRoot = runtimePaths.staticRoot.replace(/\\/g, "\\\\");
    const dashboardUrl = runtimePaths.dashboardUrl;
    const isLinux = () => process.platform === "linux";

    Object.assign(globalThis, { __static: staticRoot });
    if (process.platform === "darwin") electron.app.dock?.hide();

    const { clashClientRegistry, clashApi, showMainWindow, normalizeWindowBounds, windowBounds, trayIconController } =
        groupQuitCleanups(app, () => {
            const clashClientRegistry = createClashClientRegistry({ axios });
            registerQuitCleanup(electron.app, () => clashClientRegistry.dispose());
            const clashApi = createClashApi({ getClient: clashClientRegistry.getClient });
            const showMainWindow = createShowMainWindow({ getMainWindow: () => mainWindow });
            registerQuitCleanup(electron.app, showMainWindow.dispose);
            const normalizeWindowBounds = createWindowBoundsNormalizer({ screen: electron.screen });
            const windowBounds = new DashboardWindowBounds({
                fs,
                path,
                file: path.join(app.getPath("userData"), `${app.getName()}-window-bounds.json`),
                screen: electron.screen,
                onError: () => applicationConsole.warn("Could not restore or save dashboard window bounds")
            });
            const trayIconController = createTrayIconController({
                nativeImage: electron.nativeImage
            });

            registerClashClientInfo({
                ipcMain: authorizedIpcMain,
                registry: clashClientRegistry,
                getMainWindow: () => mainWindow
            });
            const stopNetworkChangeMonitor = registerWlanStatus({
                ipcMain: authorizedIpcMain,
                networkChangeMonitor: createNetworkChangeMonitor({
                    networkInterfaces: os.networkInterfaces
                }),
                getMainWindow: () => mainWindow
            });
            registerQuitCleanup(electron.app, stopNetworkChangeMonitor);
            return {
                clashClientRegistry,
                clashApi,
                showMainWindow,
                normalizeWindowBounds,
                windowBounds,
                trayIconController
            };
        });

    /** @template T @param {T} english @param {T} chinese */
    function localize(english, chinese) {
        return selectLanguage(trayState?.language ?? 0, chinese, english);
    }

    function relaunchApplication() {
        if (mainWindow?.isMaximized()) mainWindow.unmaximize();
        electron.app.relaunch();
        app.isQuiting = true;
        electron.app.quit();
    }

    function createApplicationWindow() {
        const shellWindow = createMainWindowShell({
            BrowserWindow: electron.BrowserWindow,
            nativeTheme: electron.nativeTheme,
            path,
            preloadPath: runtimePaths.preloadPath,
            showStartupNotice: applicationDialogs(electron.dialog).showMessageBox,
            cleanupBlockedExit: async () => {
                // Retire all dashboard requests before draining native writes.
                renderer?.close();
                return nativeSession?.cleanupBlockedExit() ?? { proxy: true, dns: true };
            },
            initializeRenderer: (window, onIsolationFailure) => {
                renderer = installSandboxedRenderer({
                    window: /** @type {import("../core/native/electron-bindings").DashboardWindow} */ (
                        /** @type {unknown} */ (window)
                    ),
                    fs,
                    path,
                    crypto: require("crypto"),
                    pathToFileURL,
                    generatedRoot: runtimePaths.generatedRoot,
                    staticRoot,
                    onIsolationFailure,
                    platform: process.platform,
                    arch: process.arch,
                    cwd: process.cwd(),
                    systemLanguage: getSystemLanguage(electron.app)
                });
            },
            staticRoot,
            isLinux,
            app: electron.app,
            dialog: nativeDialogs(electron.dialog),
            url: dashboardUrl,
            getLanguage,
            onRelaunch: relaunchApplication
        });

        mainWindow = /** @type {import("../core/native/electron-bindings").DashboardWindow} */ (
            /** @type {unknown} */ (shellWindow)
        );
        const window = mainWindow;
        windowBounds.attach(window);
        window.once("closed", () => {
            if (mainWindow === window) {
                renderer?.close();
                renderer = undefined;
                mainWindow = undefined;
            }
        });
        registerMainWindowLifecycle({
            mainWindow: window,
            app: electron.app,
            requiresDesktop: () => nativeSession?.requiresDesktop() ?? false,
            globalShortcut: electron.globalShortcut,
            getTray: () => tray
        });
        installTouchBar({
            mainWindow,
            TouchBar: electron.TouchBar,
            TouchBarButton: electron.TouchBar.TouchBarButton
        });
        // IPC, power listeners and tray resources belong to the application.
        // Their callbacks resolve the current dashboard after a window is recreated.
        if (applicationFeaturesInstalled) return;
        registerDownloadIpc({
            ipcMain: authorizedIpcMain,
            getMainWindow: () => mainWindow,
            app: electron.app,
            fs,
            path
        });
        nativeSession = registerApplicationCapabilities({
            ipcMain: authorizedIpcMain,
            app: electron.app,
            dialog: electron.dialog,
            globalShortcut: electron.globalShortcut,
            nativeTheme: electron.nativeTheme,
            powerSaveBlocker: electron.powerSaveBlocker,
            clipboard: electron.clipboard,
            shell: electron.shell,
            clashApi,
            clashClientRegistry,
            flushWindowBounds: () => windowBounds.flush(),
            unsafeUrlPolicy,
            staticRoot,
            profileWorkerPath: runtimePaths.profileWorkerPath,
            scriptWorkerPath: runtimePaths.scriptWorkerPath,
            getLanguage,
            getMainWindow: () => mainWindow
        });
        registerPowerMonitor({
            app: electron.app,
            powerMonitor,
            getMainWindow: () => mainWindow
        });
        registerWindowControlIpc({
            ipcMain: authorizedIpcMain,
            app: electron.app,
            getMainWindow: () => mainWindow,
            showMainWindow
        });
        registerTrayStatusIpc({
            ipcMain: authorizedIpcMain,
            trayIconController
        });
        registerNotificationIpc({
            ipcMain: authorizedIpcMain,
            Notification: electron.Notification,
            nativeImage: electron.nativeImage,
            shell: electron.shell,
            path,
            staticRoot
        });

        const state = createTrayState();
        trayState = state;
        /** @type {ReturnType<typeof createTrayProxyProgress>|undefined} */
        let trayProgress;
        /** @type {import("../features/tray/tray-menu-items").TrayMenuActions} */
        const trayActions = {
            requestProxyOperation: (operation, target) => trayProgress?.request(operation, target),
            getProxyProgressIcon: () => trayProgress?.getIcon(),
            updateProxyIcons: (items) =>
                trayLifecycle.updateProxyIcons(
                    items
                        .filter((item) => typeof item.id === "string")
                        .map((item) => ({ id: /** @type {string} */ (item.id), icon: item.icon }))
                ),
            showDashboard: showMainWindow,
            sendRenderer(channel, ...args) {
                return sendToRenderer(
                    mainWindow?.webContents,
                    /** @type {import("../../shared/core/ipc/contracts").IpcChannel} */ (channel),
                    ...args
                );
            },
            runTrayScript() {
                if (mainWindow) return sendToRenderer(mainWindow.webContents, IPC_CHANNELS.RUN_TRAY_SCRIPT);
            },
            toggleDevTools() {
                mainWindow?.webContents.toggleDevTools();
            },
            moveToNearestMonitor() {
                if (mainWindow) mainWindow.setBounds(normalizeWindowBounds(mainWindow.getBounds()));
                showMainWindow();
            },
            restart: relaunchApplication,
            forceQuit() {
                app.isQuiting = true;
                electron.app.quit();
            },
            requestQuit() {
                if (mainWindow?.isMaximized()) mainWindow.unmaximize();
                if (mainWindow) return sendToRenderer(mainWindow.webContents, IPC_CHANNELS.APP_EXIT);
            }
        };
        const buildTrayContextMenu = createContextMenuBuilder({
            state,
            isLinux,
            clashApi,
            nativeImage: electron.nativeImage,
            path,
            staticRoot,
            localize,
            actions: trayActions
        });
        const trayLifecycle = createTrayLifecycle({
            ipcMain: authorizedIpcMain,
            Tray: /** @type {Parameters<typeof createTrayLifecycle>[0]["Tray"]} */ (
                /** @type {unknown} */ (electron.Tray)
            ),
            Menu: /** @type {Parameters<typeof createTrayLifecycle>[0]["Menu"]} */ (
                /** @type {unknown} */ (electron.Menu)
            ),
            nativeImage: electron.nativeImage,
            path,
            staticRoot,
            buildContextMenu: buildTrayContextMenu,
            showMainWindow,
            onTrayChanged(value) {
                tray = value;
                trayIconController.setTray(value);
            }
        });
        trayLifecycle.create();

        const chineseTrayMenu = buildStaticTrayMenu({
            Menu: /** @type {Parameters<typeof buildStaticTrayMenu>[0]["Menu"]} */ (
                /** @type {unknown} */ (electron.Menu)
            ),
            locale: "cn",
            state,
            actions: trayActions
        });
        const englishTrayMenu = buildStaticTrayMenu({
            Menu: /** @type {Parameters<typeof buildStaticTrayMenu>[0]["Menu"]} */ (
                /** @type {unknown} */ (electron.Menu)
            ),
            locale: "en",
            state,
            actions: trayActions
        });
        const refreshLinuxTrayMenu = () => {
            if (isLinux() && tray) tray.setContextMenu(localize(englishTrayMenu, chineseTrayMenu));
        };

        refreshLinuxTrayMenu();
        trayProgress = createTrayProxyProgress({
            state,
            nativeImage: electron.nativeImage,
            sendRenderer: trayActions.sendRenderer,
            getMenus: () =>
                /** @type {Array<import("../features/tray/proxy-operation-progress").ProgressMenu|null>} */ (
                    /** @type {unknown} */ ([englishTrayMenu, chineseTrayMenu, trayLifecycle.getOpenMenu()])
                ),
            refreshMenu: refreshLinuxTrayMenu
        });
        registerQuitCleanup(electron.app, () => trayProgress?.dispose());
        registerTrayStateIpc({
            ipcMain: authorizedIpcMain,
            state,
            isLinux,
            getLocalizedMenu: () =>
                /** @type {import("../features/tray/proxy-operation-progress").ProgressMenu} */ (
                    /** @type {unknown} */ (localize(englishTrayMenu, chineseTrayMenu))
                ),
            getMenus: () =>
                /** @type {import("../features/tray/proxy-operation-progress").ProgressMenu[]} */ (
                    /** @type {unknown} */ ([englishTrayMenu, chineseTrayMenu])
                ),
            refreshMenu: refreshLinuxTrayMenu,
            proxyProgress: trayProgress,
            showMainWindow
        });
        speedIndicator = registerSpeedIndicator({
            ipcMain: authorizedIpcMain,
            BrowserWindow: electron.BrowserWindow,
            nativeImage: electron.nativeImage,
            app: electron.app,
            path,
            staticRoot,
            preloadPath: runtimePaths.speedIndicatorPreloadPath,
            getTray: () => tray
        });
        installApplicationMenu({
            Menu: electron.Menu,
            app: electron.app,
            shell: electron.shell,
            requestQuit: trayActions.requestQuit
        });
        applicationFeaturesInstalled = true;
    }

    markInitialized();
}

module.exports = { startApplication };
