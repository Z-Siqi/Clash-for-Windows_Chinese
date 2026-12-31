// @ts-check
"use strict";

const { groupQuitCleanups, registerQuitCleanup } = require("../core/native/quit-cleanup");
const { registerApplicationIpc } = require("../features/application/register-application-ipc");
const { applicationConsole } = require("../core/native/application-console");
const { registerWindowIpc } = require("../features/window/register-window-ipc");
const { registerDialogIpc } = require("../features/dialog/register-dialog-ipc");
const { registerGlobalShortcutIpc } = require("../features/shortcuts/register-global-shortcut-ipc");
const { registerNativeThemeIpc } = require("../features/theme/register-native-theme-ipc");
const { registerPowerSaveIpc } = require("../features/power/register-power-save-ipc");
const { registerClipboardIpc } = require("../features/application/register-clipboard-ipc");
const { registerNativeAdminIpc } = require("./register-native-admin-ipc");
const { createSudoPromptCompat } = require("../core/native/sudo-prompt-compat");
const { registerNetworkInfoIpc } = require("../features/network/register-network-info-ipc");
const { registerCoreLifecycleIpc } = require("../features/clash-core/register-core-lifecycle-ipc");
const { registerCoreShutdown } = require("../features/clash-core/register-core-shutdown");
const { ClashCoreLifecycle } = require("../features/clash-core/clash-core-lifecycle");
const { createClashServiceApi } = require("../core/network/clash-service-api");
const { registerRepositoryIpc } = require("./register-repository-ipc");
const { registerClashApiIpc } = require("./register-clash-api-ipc");
const { registerCoreStreamIpc } = require("../features/clash-core/register-core-stream-ipc");
const { registerUserScriptIpc } = require("../features/scripts/register-user-script-ipc");
const { registerProfileDownloadIpc } = require("./register-profile-download-ipc");
const { registerUserProcessIpc } = require("../features/scripts/register-user-process-ipc");
const { registerCoreLogIpc } = require("../features/logs/register-core-log-ipc");
const { registerExternalEditorIpc } = require("../features/settings/register-external-editor-ipc");
const { registerDhcpIpc } = require("../features/router/register-dhcp-ipc");
const { registerApplicationLogIpc } = require("../features/logs/register-application-log-ipc");
const { AsyncApplicationLog, applicationLogPath } = require("../features/logs/async-application-log");
const { registerPortIpc } = require("../features/network/register-port-ipc");
const { AppliedProviderState } = require("../features/providers/applied-provider-state");
const { registerProviderFileIpc } = require("../features/providers/register-provider-file-ipc");
const { registerPublicContentIpc } = require("../features/network/register-public-content-ipc");
const { readServiceCredentialsAsync: readServiceCredentials } = require("../core/network/service-credentials");
const { registerNavigationIpc } = require("../features/navigation/register-navigation-ipc");
const { createCertificateRequestOptions } = require("../../shared/core/network/certificate-request-options");
const {
    dashboardWindows,
    nativeDialogs,
    utilityWorker,
    scriptNotification
} = require("../core/native/electron-bindings");
const axios = require("axios").default;
const { createOperationActivity } = require("../../shared/core/native/operation-activity");

/**
 * @typedef {{ipcMain:import("../core/native/authorized-ipc").MainIpcTransport,
 * app:import("electron").App,dialog:import("electron").Dialog,globalShortcut:import("electron").GlobalShortcut,
 * nativeTheme:import("electron").NativeTheme,powerSaveBlocker:import("electron").PowerSaveBlocker,
 * clipboard:import("electron").Clipboard,shell:import("electron").Shell,
 * getMainWindow:()=>import("electron").BrowserWindow|undefined,
 * clashApi?:ReturnType<typeof import("../../shared/core/network/clash-api").createClashApi>,
 * clashClientRegistry:import("../core/network/clash-client-registry").ClashClientRegistry,
 * staticRoot?:string,profileWorkerPath:string,scriptWorkerPath:string,
 * unsafeUrlPolicy:import("../features/security/unsafe-url-policy").UnsafeUrlPolicy,
 * getLanguage:()=>import("../../shared/core/i18n/language").TranslationClient,flushWindowBounds?:()=>Promise<void>}} ApplicationCapabilityDependencies
 */
/** @param {ApplicationCapabilityDependencies} dependencies */
function registerApplicationCapabilities(dependencies) {
    return groupQuitCleanups(dependencies.app, () => installCapabilities(dependencies));
}
/** @param {ApplicationCapabilityDependencies} dependencies */
function installCapabilities({
    ipcMain,
    app,
    dialog,
    globalShortcut,
    nativeTheme,
    powerSaveBlocker,
    clipboard,
    shell,
    getMainWindow: getNativeWindow,
    clashApi,
    clashClientRegistry,
    staticRoot,
    profileWorkerPath,
    scriptWorkerPath,
    unsafeUrlPolicy,
    getLanguage,
    flushWindowBounds
}) {
    const getMainWindow = dashboardWindows(getNativeWindow);
    const dialogs = nativeDialogs(dialog);
    const profileActivity = createOperationActivity();
    const path = require("path");
    const fs = require("fs");
    const getSensitiveValues = () => [clashClientRegistry?.getConnectionInfo()?.secret];
    const logger =
        clashApi && staticRoot
            ? new AsyncApplicationLog({
                  fs: fs.promises,
                  deferRetention: true,
                  path,
                  file: applicationLogPath(
                      path,
                      process.platform,
                      app.getPath("home"),
                      app.getPath("userData"),
                      app.getName()
                  ),
                  getSensitiveValues
              })
            : undefined;
    /** @type {import("../core/native/authorized-ipc").MainIpcTransport} */
    const profileIpc = {
        on: ipcMain.on.bind(ipcMain),
        handle(channel, handler) {
            ipcMain.handle(channel, (...args) =>
                channel === "external-editor" && args[1] === "cancel"
                    ? handler(...args)
                    : profileActivity.run(() => handler(...args))
            );
        }
    };
    /** @type {ReturnType<typeof registerCoreShutdown>|undefined} */
    let coreShutdown;
    // The dashboard, preference stores and network inventory are always available.
    const os = require("os");
    registerApplicationIpc({
        ipcMain,
        app,
        getMainWindow,
        fs,
        path,
        os,
        async stopCore() {
            await coreShutdown?.stopCore();
        },
        preserveServiceOnQuit: () => coreShutdown?.preserveServiceOnQuit()
    });
    registerWindowIpc({ ipcMain, getMainWindow, app });
    registerDialogIpc({ ipcMain, dialog: dialogs, getMainWindow, getLanguage });
    registerGlobalShortcutIpc({ ipcMain, globalShortcut, getMainWindow });
    registerNativeThemeIpc({ ipcMain, nativeTheme, getMainWindow, app });
    registerPowerSaveIpc({ ipcMain, powerSaveBlocker, app, getMainWindow });
    registerClipboardIpc({ ipcMain, clipboard, getMainWindow });
    const yaml = require("yaml");
    const getPort = require("get-port");
    const coreFiles = (/** @type {string} */ root) =>
        app.isPackaged ? path.join(root, "files") : path.resolve("static", "files");
    /** @type {ClashCoreLifecycle|undefined} */
    let coreLifecycle;
    const repositories = registerRepositoryIpc({
        ipcMain,
        app,
        getMainWindow,
        fs,
        path,
        yaml,
        filesPath: staticRoot && coreFiles(staticRoot),
        getPort,
        uuid: require("crypto").randomUUID,
        Koa: require("koa"),
        dialog,
        shell,
        getLanguage,
        axios,
        zlib: require("zlib"),
        tarStream: require("tar-stream"),
        logger: logger || applicationConsole,
        onLogRetention(home, days) {
            logger?.setLogRetentionDays(days);
            coreLifecycle?.setLogRetentionDays(home, days);
        },
        activity: profileActivity
    });
    const childProcess = require("child_process");
    registerNetworkInfoIpc({
        ipcMain,
        getMainWindow,
        platform: process.platform,
        networkInterfaces: os.networkInterfaces,
        exec: childProcess.exec,
        isIP: require("net").isIP,
        isIPv4: require("net").isIPv4
    });

    // Navigation and public content also require the full host, even though
    // they do not call the controller directly.
    if (clashApi && staticRoot && logger) {
        registerNavigationIpc({
            ipcMain,
            app,
            getMainWindow,
            fs,
            path,
            shell,
            allowExternalHttp: () => unsafeUrlPolicy?.allowsExternalHttp() === true
        });
        registerPublicContentIpc({
            ipcMain,
            getMainWindow,
            axios,
            certificateRequestOptions: (url) =>
                createCertificateRequestOptions({
                    url,
                    allowsCertificate: (/** @type {string} */ value) =>
                        unsafeUrlPolicy?.allowsCertificate(value, getMainWindow()?.webContents) === true
                })
        });
        registerPortIpc({
            ipcMain,
            getMainWindow,
            net: require("net"),
            dgram: require("dgram"),
            getPort,
            clashApi,
            permissionMayDiffer: process.platform !== "win32"
        });
        registerApplicationLogIpc({
            ipcMain,
            getMainWindow,
            app,
            shell,
            fs,
            path,
            logger,
            getSensitiveValues
        });
        registerDhcpIpc({
            ipcMain,
            app,
            getMainWindow,
            powerSaveBlocker,
            dhcp: require("dhcp"),
            networkInterfaces: os.networkInterfaces,
            isIPv4: require("net").isIPv4
        });
        const { parseProfileYaml } = require("../../shared/core/clash-core/profile-yaml");
        const appliedProviders = new AppliedProviderState((source) =>
            parseProfileYaml(yaml, source, { prettyErrors: false, strict: false })
        );
        registerClashApiIpc({
            ipcMain,
            app,
            getMainWindow,
            clashApi,
            activity: profileActivity,
            onConfigApplied: (config) => {
                if (config && typeof config === "object" && "payload" in config && typeof config.payload === "string")
                    appliedProviders.publish(config.payload);
            }
        });
        registerProviderFileIpc({
            ipcMain,
            app,
            getMainWindow,
            fs,
            path,
            dialog: dialogs,
            shell,
            getLanguage,
            getProviders: () => appliedProviders.get()
        });
        registerCoreStreamIpc({
            ipcMain,
            app,
            getMainWindow,
            getConnectionInfo: clashClientRegistry.getConnectionInfo,
            WebSocket: require("ws")
        });
        registerUserProcessIpc({
            ipcMain,
            app,
            getMainWindow,
            fs,
            path,
            yaml,
            childProcess
        });
        registerExternalEditorIpc({
            ipcMain: profileIpc,
            app,
            getMainWindow,
            fs,
            path,
            yaml,
            childProcess
        });
        const forkWorker = (
            /** @type {string} */ file,
            /** @type {string[]} */ args,
            /** @type {{serviceName:string,stdio:"ignore"}} */ options
        ) => utilityWorker(require("electron").utilityProcess.fork(file, args, options));
        registerProfileDownloadIpc({
            ipcMain: profileIpc,
            app,
            getMainWindow,
            fs,
            path,
            yaml,
            profilesRepository: repositories.profiles,
            captureWatcher: repositories.captureWatcher,
            settingsRepository: repositories.settings,
            authorizeDownload: repositories.authorizeDownload,
            Notification: require("electron").Notification,
            forkWorker,
            workerPath: profileWorkerPath
        });
        registerUserScriptIpc({
            ipcMain,
            app,
            getMainWindow,
            fs,
            path,
            yaml,
            dialog: dialogs,
            getLanguage,
            Notification: scriptNotification(require("electron").Notification),
            clashApi,
            forkWorker,
            workerPath: scriptWorkerPath
        });
        const standardHome = path.resolve(app.getPath("home"), ".config", "clash");
        const portableHome = path.resolve(app.getPath("exe"), "..", "data");
        coreLifecycle = new ClashCoreLifecycle({
            childProcess,
            fs,
            deferRetention: true,
            path,
            clashApi,
            logger,
            allowedHomes: [standardHome, portableHome],
            filesPath: coreFiles(staticRoot),
            platform: process.platform,
            arch: process.arch,
            getSensitiveValues,
            getControllerPort: () => clashClientRegistry.getConnectionInfo()?.controllerPort,
            serviceApi: createClashServiceApi({
                client: axios,
                getCredentials: async (home) => {
                    const selectedHome =
                        home ||
                        (await fs.promises.access(portableHome).then(
                            () => portableHome,
                            () => standardHome
                        ));
                    return readServiceCredentials({ fs, path, home: selectedHome });
                }
            })
        });
        registerCoreLifecycleIpc({ ipcMain, getMainWindow, lifecycle: coreLifecycle });
        // Service Mode rotates outside this process, and idle sessions may
        // never write a GUI message at midnight.
        const maintenance = setInterval(
            () => {
                logger.cleanupLogs();
                void coreLifecycle?.cleanupLogs();
            },
            60 * 60 * 1000
        );
        maintenance.unref();
        registerQuitCleanup(app, () => clearInterval(maintenance));
        coreShutdown = registerCoreShutdown({ app, lifecycle: coreLifecycle, logger, flushWindowBounds });
        registerCoreLogIpc({
            ipcMain,
            getMainWindow,
            getLogFile: () => coreLifecycle?.currentLogFile() || "",
            readLastLines: require("read-last-lines"),
            path,
            shell
        });
    }

    // The existing native commands also support a host without a running core.
    const native = registerNativeAdminIpc({
        ipcMain,
        app,
        getMainWindow,
        getActiveCore: () => coreLifecycle?.getActiveCore() ?? null,
        fs,
        path,
        crypto: require("crypto"),
        childProcess,
        sudoPrompt: createSudoPromptCompat({
            sudoPrompt: {
                exec: (command, options, callback) =>
                    require("@vscode/sudo-prompt").exec(command, options, (error, stdout, stderr) =>
                        callback(error ?? null, stdout, stderr)
                    )
            },
            util: require("util")
        }),
        axios,
        getPort,
        shell
    });
    return {
        requiresDesktop: native.requiresDesktop,
        cleanupBlockedExit: () => native.cleanupBlockedExit(repositories.dnsResetForExit)
    };
}

module.exports = { registerApplicationCapabilities };
