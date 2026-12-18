// @ts-check
"use strict";
const { IPC_CHANNELS } = require("../../shared/core/ipc/contracts");

const qrcode = require("qrcode");
const draggable = require("vuedraggable");

const { createClashApi } = require("../../shared/core/network/clash-api");
const { connectionStatus, proxyStatus } = require("../features/application-state/status");
const { normalizeStructuredLog, parseCoreLogLine } = require("../../shared/features/clash-core/core-api-compat");
const { createGeneralPage } = require("../features/clash-core/general-page");
const { createGeneralPageWorkflow } = require("../features/clash-core/general-page-workflow");
const { createConnectionsPage } = require("../features/connections/page");
const { renderConnectionDisconnectSettings } = require("../features/connections/settings-view");
const { createFeedbackPage } = require("../features/feedback/page");
const { createHomePage } = require("../features/home/page");
const { createLogsPage } = require("../features/logs/page");
const { MixinPreparation } = require("../features/mixin/mixin-preparation");
const { createProfileEditor } = require("../features/profiles/profile-editor-page");
const { buildProxyConfig } = require("../features/profiles/proxy-editor-config");
const { createRuleEditor } = require("../features/profiles/rule-editor-page");
const { createServerPage } = require("../features/profiles/server-page");
const { createServerPageWorkflow } = require("../features/profiles/server-page-workflow");
const { createProvidersPage } = require("../features/providers/page");
const { createProxiesPage } = require("../features/proxies/page");
const { defineComponent } = require("../features/renderer-ui/component");
const { createRouterPage } = require("../features/router/page");
const { createSettingsPage } = require("../features/settings/page");
const { createRendererConfiguration } = require("./configuration");
const { refreshProfile, invalidateProfileRefresh, refreshTapAfterSetup } = require("./refresh-profile");
const { persistSelection } = require("../features/profiles/persist-selection");
const { networkModeDiagnostics } = require("../features/profiles/network-mode-diagnostics");
const { buildTunConfig } = require("../features/tun/build-tun-config");

/** @param {Pick<import("./runtime-types").Dashboard,"runtime"|"components"|"modifyState"> & {Vuex:typeof import("vuex"),version:string}} options */
function createRendererPages({ Vuex, modifyState, runtime, components, version }) {
    const language = runtime.getLanguage;
    const languageIndex = () => modifyState.language;
    const {
        axios,
        cache,
        cron,
        defaultBypass,
        defaultPac,
        electron,
        firewall,
        getPort,
        getDefaultInterface,
        getNetworkInterfaces,
        getWlanInterfaces,
        keys,
        lodash,
        logger,
        moment,
        mousetrap,
        net,
        path,
        platform,
        profileParser,
        runMacSystemProxyCommand,
        scheduler,
        scripts,
        serviceModule,
        store,
        utilities,
        uuid,
        yaml
    } = runtime;

    const mixinPreparation = new MixinPreparation({
        parseYaml: yaml.parse,
        validateCode: (source) => runtime.validateMixinCode(source),
        persist: (obj) => store.dispatch("PATCH_SETTINGS", { obj })
    });
    const home = createHomePage({
        defineComponent,
        Vuex,
        lodash,
        draggable,
        cache,
        connectionStatus,
        proxyStatus,
        runtimeProcess: runtime.processObject,
        electron,
        path,
        moment,
        scheduler,
        keys,
        Hint: components.Hint,
        logger,
        httpClient: axios,
        yaml,
        publicContent: runtime.publicContent,
        notify: utilities.notify,
        showMessageBox: utilities.showMessageBox,
        updateYaml: utilities.updateYaml,
        hash: utilities.hashText,
        sleep: utilities.delay,
        detectInterface: getDefaultInterface,
        getPort,
        checkMixedPort: runtime.checkMixedPort,
        openCoreLog: runtime.openCoreLog,
        startPacServer: async (/** @type {string} */ home) => {
            const result = await runtime.coreConfigRepository.startPac(home);
            store.commit("SET_INNER_SERVER_PORT", { port: result.port });
            return result;
        },
        refreshTapRuntime: (
            /** @type {import("./refresh-types").RefreshView} */ vm,
            /** @type {boolean|undefined} */ installed
        ) =>
            refreshTapAfterSetup(
                vm,
                {
                    hasTap: runtime.profileNetworkEffects.hasTap,
                    connectedStatus: connectionStatus.CONNECTED,
                    getLanguage: language
                },
                installed
            ),
        downloadProfile: profileParser.downloadProfile,
        net,
        runMacCommand: runMacSystemProxyCommand,
        getWlanInterfaces,
        mousetrap,
        cron,
        serviceStatus: serviceModule.statusService,
        serviceActiveStatus: serviceModule.status.Active,
        getLanguage: language,
        invalidateRendererProfile: invalidateProfileRefresh,
        refreshRendererProfile: (
            /** @type {import("./refresh-types").RefreshView} */ vm,
            /** @type {import("./refresh-types").RefreshDependencies} */ dependencies
        ) =>
            refreshProfile(vm, {
                ...dependencies,
                onProfileApplied: () => store.commit("ADD_PROFILE_REFRESH_TIMES", { times: 1 })
            }),
        profileNetworkEffects: runtime.profileNetworkEffects,
        runMixin: runtime.runMixin,
        prepareMixin: (/** @type {import("../features/mixin/mixin-preparation").MixinPreferences} */ settings) =>
            mixinPreparation.prepare(settings),
        runTrayScript: runtime.runTrayScript,
        startUserProcesses: runtime.startUserProcesses,
        profileFiles: runtime.profilesRepository,
        createRendererConfiguration: (/** @type {import("./configuration").ConfigurationView} */ vm) =>
            createRendererConfiguration(vm, {
                profilesRepository: runtime.profilesRepository,
                coreConfigRepository: runtime.coreConfigRepository
            }),
        persistSelection,
        createTunRuntime: () => runtime.tun,
        createClashCoreRuntime: () => runtime.coreLifecycle,
        isMacOS: platform.isMacOS,
        isWindows: platform.isWindows
    });

    const generalWorkflow = createGeneralPageWorkflow({
        getLanguage: language,
        path,
        moment,
        yaml,
        electron,
        cache,
        keys,
        checkMixedPort: runtime.checkMixedPort,
        getNetworkInterfaces,
        getTapInstalled: runtime.profileNetworkEffects.hasTap,
        getNetworkDiagnostics: (vm) =>
            networkModeDiagnostics({
                config: vm.currentProfilePayload,
                tunRequested: vm.isTunEnable,
                tunConfig: buildTunConfig(
                    vm.homeState.tunSettings,
                    runtime.processObject.platform,
                    vm.settings.proxyCore
                ),
                systemProxyOn: vm.isSystemProxyOn,
                tapActive: !!vm.homeState.tapActive
            }),
        terminal: runtime.terminal,
        coreConfigRepository: runtime.coreConfigRepository,
        platform: {
            isMacOS: platform.isMacOS,
            isWindows: platform.isWindows,
            isLinux: platform.isLinux
        },
        connectedStatus: connectionStatus.CONNECTED,
        service: {
            inspect: serviceModule.inspect,
            coreState: () => runtime.coreLifecycle.getServiceState(),
            needUpdate: serviceModule.needUpdate,
            update: serviceModule.updateService,
            install: (method) => serviceModule.installService(method === 1 || method === 0 ? method : undefined),
            uninstall: serviceModule.uninstallService
        },
        firewall: {
            remove: firewall.remove,
            add: firewall.add,
            status: firewall.status
        },
        utilities: {
            updateYaml: utilities.updateYaml,
            showMessageBox: utilities.showMessageBox,
            notify: (title, message, silent) => utilities.notify(title, message, { silent })
        }
    });
    const general = createGeneralPage({
        defineComponent,
        Vuex,
        getLanguage: language,
        version,
        workflow: generalWorkflow,
        components,
        shell: electron.shell,
        openHome: (directory) => electron.ipcRenderer.invoke(IPC_CHANNELS.APPLICATION_FOLDER, "home", directory),
        yaml,
        readCoreLog: runtime.readCoreLog,
        platform: { isMacOS: platform.isMacOS, isWindows: platform.isWindows },
        utilities: {
            buildTunConfig: (
                /** @type {Parameters<typeof buildTunConfig>[0]} */ settings,
                /** @type {unknown} */ coreType
            ) => buildTunConfig(settings, runtime.processObject.platform, coreType),
            showMessageBox: utilities.showMessageBox
        },
        scheduler,
        getNetworkAddresses: runtime.getNetworkAddresses
    });

    const logs = createLogsPage({
        defineComponent,
        Vuex,
        getLanguage: language,
        moment,
        flattenValues: utilities.flattenValues,
        notify: utilities.notify,
        uniqueId: lodash.uniqueId,
        connectedStatus: connectionStatus.CONNECTED,
        clipboard: electron.clipboard,
        readCoreLog: runtime.readCoreLog,
        cache,
        keys,
        SelectView: components.SelectView,
        normalizeStructuredLog,
        parseCoreLogLine
    });
    const provider = createProvidersPage({
        defineComponent,
        Vuex,
        getLanguage: language,
        moment,
        connectedStatus: connectionStatus.CONNECTED,
        providerFiles: runtime.providerFiles,
        onProxyProviderUpdated: () => store.commit("ADD_PROXY_REFRESH_TIMES", { times: 1 }),
        Hint: components.Hint
    });
    const proxy = createProxiesPage({
        defineComponent,
        Hint: components.Hint,
        Vuex,
        Navigator: components.Navigator,
        CancelToken: axios.CancelToken,
        cache,
        keys,
        lodash,
        runUserScript: scripts.run,
        cloneJson: utilities.cloneJson,
        proxyScriptType: scripts.proxyScriptType,
        connectedStatus: connectionStatus.CONNECTED,
        scheduler,
        getLanguage: language
    });
    const router = createRouterPage({
        defineComponent,
        Vuex,
        getLanguage: language,
        cache,
        keys,
        getNetworkInterfaces,
        dhcpService: runtime.dhcpService
    });

    const ProfileEditor = createProfileEditor({
        defineComponent,
        getLanguage: language,
        buildProxyConfig,
        yaml,
        draggable,
        profileFiles: runtime.profilesRepository
    });
    const RuleEditor = createRuleEditor({
        defineComponent,
        Vuex,
        getLanguage: language,
        moment,
        yaml,
        lodash,
        profileFiles: runtime.profilesRepository,
        notify: utilities.notify,
        cloneJson: utilities.cloneJson
    });
    const serverWorkflow = createServerPageWorkflow({
        profileFiles: runtime.profilesRepository,
        labels: language(),
        getLanguage: language,
        moment,
        yaml,
        electron,
        lodash,
        CancelToken: axios.CancelToken,
        downloadProfile: profileParser.downloadProfile,
        runUserScript: scripts.run,
        profileScriptType: scripts.profileScriptType,
        scheduler,
        confirmOpenExternal: utilities.confirmOpenExternal,
        cloneJson: utilities.cloneJson,
        showMessageBox: utilities.showMessageBox,
        formatBytes: utilities.formatBytes
    });
    const server = createServerPage({
        defineComponent,
        Vuex,
        getLanguage: language,
        workflow: serverWorkflow,
        draggable,
        ProfileEditor,
        RuleEditor,
        Hint: components.Hint,
        qrcode,
        shortenText: utilities.shortenText,
        confirmOpenExternal: utilities.confirmOpenExternal
    });

    const connection = createConnectionsPage({
        defineComponent,
        Hint: components.Hint,
        cache,
        keys,
        moment,
        Vuex,
        connectedStatus: connectionStatus.CONNECTED,
        path,
        EscCapture: components.EscCapture,
        formatBytes: utilities.formatBytes,
        notify: (title, message, silent) => utilities.notify(title, message, { silent }),
        clipboard: electron.clipboard,
        getLanguage: language,
        getLanguageIndex: languageIndex
    });
    const setting = createSettingsPage({
        openApplicationLog: runtime.openApplicationLog,
        externalEditor: runtime.externalEditor,
        profileDirectory: runtime.profileDirectory,
        defineComponent,
        cache,
        yaml,
        SimpleInput: components.SimpleInput,
        SelectView: components.SelectView,
        SwitchView: components.SwitchView,
        draggable,
        Navigator: components.Navigator,
        Hint: components.Hint,
        defaultBypass,
        defaultPac,
        getNetworkInterfaces,
        electron,
        path,
        uuid,
        isMacOS: platform.isMacOS,
        isWindows: platform.isWindows,
        showMessageBox: utilities.showMessageBox,
        updateYaml: utilities.updateYaml,
        Info: components.InfoIcon,
        getWlanInterfaces,
        getLanguage: language,
        setLanguageIndex: runtime.setLanguageIndex,
        languageKey: "language",
        renderConnectionDisconnectSettings
    });
    const about = createFeedbackPage({
        defineComponent,
        escCaptureComponent: components.EscCapture,
        getLanguage: language,
        cache,
        keys,
        publicContent: runtime.publicContent,
        shell: electron.shell
    });

    return { home, general, proxy, provider, log: logs, server, connection, router, setting, about };
}

module.exports = { createRendererPages };
