// @ts-check
"use strict";
const { parsePort } = require("../../shared/core/network/tcp-port");

const { IPC_CHANNELS } = require("../../shared/core/ipc/contracts");

const axios = require("axios").default;
const { BigNumber } = require("bignumber.js");
const lodash = require("lodash");
const moment = require("../core/i18n/moment");
const mousetrap = require("mousetrap");
const { CronSchedule: cron } = require("../../shared/core/time/cron-match");
const yaml = require("yaml");

const { createPlatform } = require("../../shared/core/runtime/platform");
const { createIntervalScheduler } = require("../../shared/core/runtime/interval-scheduler");
const { createIpcTransport } = require("../core/native/ipc-transport");
const { createClipboardClient } = require("../core/native/clipboard-client");
const { createNativeAdminClient } = require("../core/native/native-admin-client");
const { createJsonCache } = require("../../shared/core/storage/json-cache");
const { randomUuid } = require("../../shared/core/crypto/browser-uuid");
const { md5 } = require("../../shared/core/crypto/md5");
const { createBrowserPath } = require("../../shared/core/runtime/browser-path");
const net = require("../../shared/core/network/browser-ip");
const { createApplicationLogClient } = require("../core/native/application-log-client");
const { createPublicContentClient } = require("../core/native/public-content-client");
const { createRendererAppModule, createRendererStore } = require("./create-renderer-store");
const { createRendererUtilities } = require("./utilities");
const { createRendererLanguage } = require("./language-runtime");
const { connectionStatus, proxyStatus } = require("../features/application-state/status");
const { createNetworkInfoClient } = require("../core/native/network-info-client");
const { createCoreLifecycleClient } = require("../core/native/core-lifecycle-client");
const { createRepositoryClients } = require("../core/native/repository-client");
const { createCoreConfigClient } = require("../core/native/core-config-client");
const { createClashApiClient } = require("../core/native/clash-api-client");
const { createCoreStreamClient } = require("../core/native/core-stream-client");
const { createTunClient } = require("../core/native/tun-client");
const { createExternalEditorClient } = require("../core/native/external-editor-client");
const { createDhcpClient } = require("../core/native/dhcp-client");
const { createProviderFileClient } = require("../core/native/provider-file-client");
const { getDefaultBypass, defaultPac } = require("../../shared/features/network/proxy-defaults");
const { createProfileDownloadClient } = require("../core/native/profile-download-client");
const { PROFILE_SCRIPT, PROXY_SCRIPT, createUserScriptClient } = require("../core/native/user-script-client");
const { createServiceModeClient } = require("../core/native/service-mode-client");
const { createOperationActivity } = require("../../shared/core/native/operation-activity");
const { createProfileDirectoryClient } = require("../core/native/profile-directory-client");

/** @param {unknown} value */
function readTapInfo(value) {
    if (!value || typeof value !== "object") return null;
    const { ip, subnet, gateway } = /** @type {Record<string,unknown>} */ (value);
    if ([ip, subnet, gateway].some((field) => field !== undefined && typeof field !== "string")) return null;
    return /** @type {import("../core/native/tun-client").TapInfo} */ (value);
}

/** @param {import("./runtime-types").RuntimeOptions} options */
function createRendererRuntime({ electronHost = require("electron"), ...options }) {
    const ipcRenderer = createIpcTransport(electronHost.ipcRenderer);
    try {
        return composeRuntime({ ...options, electronHost, ipcRenderer });
    } catch (error) {
        ipcRenderer.dispose();
        throw error;
    }
}

/** @param {import("./runtime-types").RuntimeOptions & {electronHost:NonNullable<import("./runtime-types").RuntimeOptions["electronHost"]>,ipcRenderer:ReturnType<typeof createIpcTransport>}} options */
function composeRuntime({
    Vuex,
    modifyState,
    windowObject,
    staticRoot,
    processObject = process,
    electronHost,
    ipcRenderer
}) {
    const platform = createPlatform(processObject);
    const path = createBrowserPath({ platform: processObject.platform, cwd: processObject.cwd?.() || staticRoot });
    const uuid = () => randomUuid(windowObject.crypto);
    const cache = createJsonCache(windowObject.localStorage);
    const preferenceKeys = require("../features/settings/preference-keys").preferenceKeys;
    const electron = Object.assign({}, electronHost, {
        ipcRenderer,
        clipboard: createClipboardClient(ipcRenderer),
        shell: {
            openExternal: (/** @type {string} */ url) => ipcRenderer.invoke(IPC_CHANNELS.EXTERNAL_NAVIGATION, url)
        }
    });
    const language = createRendererLanguage({ modifyState, cache, ipcRenderer: electron.ipcRenderer });
    const logger = createApplicationLogClient({ ipcRenderer: electron.ipcRenderer });
    /** @type {import("./runtime-types").DashboardStore} */
    let store;
    let disposed = false;
    const profileActivity = createOperationActivity();
    const repositories = createRepositoryClients({
        ipcRenderer: electron.ipcRenderer,
        getHome: () => store.state.app.clashPath,
        activity: profileActivity
    });
    const controllerApi = createClashApiClient({
        ipcRenderer: electron.ipcRenderer,
        isReady: () => Boolean(!disposed && store && store.getters.controllerPort > 0),
        onRequestChange: (count) => {
            if (!disposed) store.commit("ADD_AXIOS_FLYING_REQUEST_COUNT", { count });
        }
    });
    const controllerStreams = createCoreStreamClient({
        ipcRenderer: electron.ipcRenderer,
        isReady: controllerApi.isReady
    });
    const appModule = createRendererAppModule({
        path,
        yaml,
        trim: lodash.trim,
        platform: processObject.platform,
        arch: processObject.arch,
        cache,
        keys: preferenceKeys,
        connectionStatus,
        proxyStatus,
        systemLanguage: processObject.systemLanguage,
        ipcRenderer: electron.ipcRenderer,
        modifyState,
        labels: language.getLanguage(),
        settingsRepository: repositories.settings,
        profilesRepository: repositories.profiles,
        controllerApi,
        controllerStreams
    });
    store = createRendererStore({ Vuex, modules: { app: appModule } });
    const utilities = createRendererUtilities({
        platform: processObject.platform,
        updateConfig: (key, value) => coreConfigRepository.update(store.state.app.clashPath, key, value),
        path,
        yaml,
        hashText: md5,
        BigNumber,
        store,
        ipcRenderer: electron.ipcRenderer,
        shell: electron.shell,
        Notification: windowObject.Notification,
        getLanguage: () => modifyState.language,
        cache,
        keys: preferenceKeys
    });
    const scheduler = createIntervalScheduler({
        isActive: () => store.state.app.isWindowShow,
        createId: lodash.uniqueId,
        onError: () => logger.warn("Scheduled renderer update failed")
    });
    const nativeAdmin = createNativeAdminClient({
        ipcRenderer: electron.ipcRenderer,
        getBinaryPath: () => store.getters.clashBinaryPath,
        getClashPath: () => store.state.app.clashPath,
        getFilesPath: () => store.getters.filesPath
    });
    const firewall = nativeAdmin.firewall;
    const serviceModule = createServiceModeClient({ service: nativeAdmin.service });
    /** @param {string[]} args */
    const runMacSystemProxyCommand = (args) => {
        if (args[0] !== "-dns") return Promise.reject(new Error("Unsupported DNS operation"));
        if (args[1] === "query") return nativeAdmin.dns.query();
        if (args[1] === "reset") return nativeAdmin.dns.reset();
        return nativeAdmin.dns.set(String(args[1]).split(","));
    };
    const profileParser = createProfileDownloadClient({
        discardDownload: repositories.profiles.discardDownload,
        store,
        ipcRenderer: electron.ipcRenderer,
        getLanguage: () => modifyState.language,
        activity: profileActivity
    });
    const userScriptRunner = createUserScriptClient({
        ipcRenderer: electron.ipcRenderer,
        getHome: () => store.state.app.clashPath,
        onError: () => utilities.notify("Script", "User script failed"),
        onUnavailable: (status) =>
            utilities.showMessageBox({
                message: language
                    .getLanguage()
                    [status === "disabled" ? "actionScriptsDisabled" : "actionScriptNotConfigured"]()
            })
    });
    const networkInfo = createNetworkInfoClient({ ipcRenderer: electron.ipcRenderer });
    const coreLifecycle = createCoreLifecycleClient({ ipcRenderer: electron.ipcRenderer });
    const dhcpService = createDhcpClient({ ipcRenderer });
    const coreConfigRepository = createCoreConfigClient({
        ipcRenderer: electron.ipcRenderer,
        shouldReplaceWintun: utilities.isNewVersion
    });

    return {
        ...language,
        dispose() {
            if (disposed) return;
            disposed = true;
            appModule.dispose();
            controllerApi.dispose();
            controllerStreams.dispose();
            coreLifecycle.dispose();
            dhcpService.dispose();
            scheduler.dispose();
            ipcRenderer.dispose();
        },
        axios,
        cache,
        cron,
        coreLifecycle,
        coreConfigRepository,
        defaultBypass: getDefaultBypass(processObject.platform),
        defaultPac,
        downloadProfile: profileParser.downloadProfile,
        electron,
        firewall,
        getPort: async () => {
            const value = await electron.ipcRenderer.invoke(IPC_CHANNELS.LOOPBACK_PORT, "random");
            if (typeof value !== "number" || parsePort(value) === null) throw Error("Invalid loopback port response");
            return value;
        },
        checkMixedPort: (/** @type {number} */ port) =>
            electron.ipcRenderer
                .invoke(IPC_CHANNELS.LOOPBACK_PORT, "mixed-available", port)
                .then((value) => value === true),
        ...networkInfo,
        keys: preferenceKeys,
        lodash,
        logger,
        moment,
        mousetrap,
        net,
        path,
        platform,
        processObject,
        profileParser,
        profileDirectory: createProfileDirectoryClient({
            ipcRenderer: electron.ipcRenderer,
            getHome: () => store.state.app.clashPath,
            activity: profileActivity
        }),
        settingsRepository: repositories.settings,
        profilesRepository: repositories.profiles,
        runMacSystemProxyCommand,
        scheduler,
        scripts: { profileScriptType: PROFILE_SCRIPT, proxyScriptType: PROXY_SCRIPT, run: userScriptRunner.run },
        serviceModule,
        systemProxy: nativeAdmin.systemProxy,
        profileNetworkEffects: nativeAdmin.profileNetworkEffects,
        terminal: nativeAdmin.terminal,
        runMixin: (/** @type {unknown} */ payload) =>
            electron.ipcRenderer.invoke(IPC_CHANNELS.USER_SCRIPT, {
                home: store.state.app.clashPath,
                scriptType: "mixin",
                payload
            }),
        runTrayScript: () =>
            electron.ipcRenderer.invoke(IPC_CHANNELS.USER_SCRIPT, {
                home: store.state.app.clashPath,
                scriptType: "tray"
            }),
        startUserProcesses: () =>
            electron.ipcRenderer.invoke(IPC_CHANNELS.USER_PROCESSES_START, store.state.app.clashPath),
        validateMixinCode: (/** @type {string} */ source) =>
            electron.ipcRenderer.invoke(IPC_CHANNELS.MIXIN_CODE_VALIDATE, source),
        externalEditor: createExternalEditorClient({
            ipcRenderer: electron.ipcRenderer,
            getHome: () => store.state.app.clashPath,
            activity: profileActivity
        }),
        dhcpService,
        providerFiles: createProviderFileClient({
            ipcRenderer: electron.ipcRenderer,
            getHome: () => store.state.app.clashPath
        }),
        publicContent: createPublicContentClient({ ipcRenderer: electron.ipcRenderer }),
        readCoreLog: (/** @type {number} */ lineCount) =>
            electron.ipcRenderer
                .invoke(IPC_CHANNELS.CORE_LOG_READ, lineCount)
                .then((value) => (typeof value === "string" ? value : "")),
        openCoreLog: (/** @type {boolean} */ folder) => electron.ipcRenderer.invoke(IPC_CHANNELS.CORE_LOG_OPEN, folder),
        openApplicationLog: (/** @type {string} */ kind) =>
            electron.ipcRenderer.invoke(IPC_CHANNELS.APPLICATION_LOG_OPEN, kind),
        tun: createTunClient({
            tun: nativeAdmin.tun,
            getTapInfo: () => readTapInfo(cache.get(preferenceKeys.TAP_INFO))
        }),
        staticRoot,
        store,
        utilities,
        uuid: { v4: uuid },
        yaml
    };
}

module.exports = { createRendererRuntime };
