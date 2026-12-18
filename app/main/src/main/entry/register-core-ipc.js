// @ts-check
"use strict";

const { registerApplicationIpc } = require("../features/application/register-application-ipc");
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
 * getLanguage:()=>import("../../shared/core/i18n/language").TranslationClient,flushWindowBounds?:()=>Promise<void>}} CoreIpcDependencies
 */
/** @param {CoreIpcDependencies} dependencies */
function registerCoreIpc({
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
                  path,
                  file: applicationLogPath(
                      path,
                      process.platform,
                      app.getPath("home"),
                      app.getPath("userData"),
                      app.getName()
                  ),
                  console,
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
    registerApplicationIpc({
        ipcMain,
        app,
        getMainWindow,
        fs: require("fs"),
        path: require("path"),
        os: require("os"),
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
    const repositories = registerRepositoryIpc({
        ipcMain,
        app,
        getMainWindow,
        fs: require("fs"),
        path: require("path"),
        yaml: require("yaml"),
        filesPath:
            staticRoot &&
            (app.isPackaged ? require("path").join(staticRoot, "files") : require("path").resolve("static", "files")),
        getPort: require("get-port"),
        uuid: require("crypto").randomUUID,
        Koa: require("koa"),
        dialog,
        shell,
        getLanguage,
        axios: axios,
        zlib: require("zlib"),
        tarStream: require("tar-stream"),
        logger: logger || console,
        activity: profileActivity
    });
    registerNetworkInfoIpc({
        ipcMain,
        getMainWindow,
        platform: process.platform,
        networkInterfaces: require("os").networkInterfaces,
        exec: require("child_process").exec,
        isIP: require("net").isIP,
        isIPv4: require("net").isIPv4
    });
    /** @type {ClashCoreLifecycle|undefined} */
    let coreLifecycle;
    if (clashApi && staticRoot && logger) {
        registerNavigationIpc({
            ipcMain,
            app,
            getMainWindow,
            fs: require("fs"),
            path: require("path"),
            shell,
            allowExternalHttp: () => unsafeUrlPolicy?.allowsExternalHttp() === true
        });
        registerPublicContentIpc({
            ipcMain,
            getMainWindow,
            axios: axios,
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
            getPort: require("get-port"),
            clashApi,
            permissionMayDiffer: process.platform !== "win32"
        });
        registerApplicationLogIpc({
            ipcMain,
            getMainWindow,
            app,
            shell,
            fs: require("fs"),
            path: require("path"),
            logger,
            getSensitiveValues
        });
        registerDhcpIpc({
            ipcMain,
            app,
            getMainWindow,
            powerSaveBlocker,
            dhcp: require("dhcp"),
            networkInterfaces: require("os").networkInterfaces,
            isIPv4: require("net").isIPv4
        });
        const appliedProviders = new AppliedProviderState((source) =>
            require("yaml").parse(source, { prettyErrors: false, strict: false })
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
            fs: require("fs"),
            path: require("path"),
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
            yaml: require("yaml"),
            childProcess: require("child_process")
        });
        registerExternalEditorIpc({
            ipcMain: profileIpc,
            app,
            getMainWindow,
            fs,
            path,
            yaml: require("yaml"),
            childProcess: require("child_process")
        });
        registerProfileDownloadIpc({
            ipcMain: profileIpc,
            app,
            getMainWindow,
            fs,
            path,
            yaml: require("yaml"),
            profilesRepository: repositories.profiles,
            settingsRepository: repositories.settings,
            authorizeDownload: repositories.authorizeDownload,
            Notification: require("electron").Notification,
            forkWorker: (...args) => utilityWorker(require("electron").utilityProcess.fork(...args)),
            workerPath: profileWorkerPath
        });
        registerUserScriptIpc({
            ipcMain,
            app,
            getMainWindow,
            fs,
            path,
            yaml: require("yaml"),
            dialog: dialogs,
            getLanguage,
            Notification: scriptNotification(require("electron").Notification),
            clashApi,
            forkWorker: (...args) => utilityWorker(require("electron").utilityProcess.fork(...args)),
            workerPath: scriptWorkerPath
        });
        const standardHome = path.resolve(app.getPath("home"), ".config", "clash");
        const portableHome = path.resolve(app.getPath("exe"), "..", "data");
        coreLifecycle = new ClashCoreLifecycle({
            childProcess: require("child_process"),
            fs,
            path,
            clashApi,
            logger,
            allowedHomes: [standardHome, portableHome],
            filesPath: app.isPackaged ? path.join(staticRoot, "files") : path.resolve("static", "files"),
            platform: process.platform,
            arch: process.arch,
            getSensitiveValues: () => [clashClientRegistry.getConnectionInfo()?.secret],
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
    registerNativeAdminIpc({
        ipcMain,
        app,
        getMainWindow,
        getActiveCore: () => coreLifecycle?.getActiveCore() ?? null,
        fs: require("fs"),
        path: require("path"),
        crypto: require("crypto"),
        childProcess: require("child_process"),
        sudoPrompt: createSudoPromptCompat({
            sudoPrompt: {
                exec: (command, options, callback) =>
                    require("@vscode/sudo-prompt").exec(command, options, (error, stdout, stderr) =>
                        callback(error ?? null, stdout, stderr)
                    )
            },
            util: require("util")
        }),
        axios: axios,
        getPort: require("get-port"),
        shell
    });
}

module.exports = { registerCoreIpc };
