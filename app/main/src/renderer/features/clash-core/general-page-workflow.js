// @ts-check
"use strict";

const { GeneralNetworkActions } = require("./general-network-actions");
const { GeneralServiceActions } = require("./general-service-actions");
const { GeneralConfigurationActions } = require("./general-configuration-actions");
const { GeneralNavigationActions } = require("./general-navigation-actions");
const { GeneralMaintenanceActions } = require("./general-maintenance-actions");
const { GeneralPageSession } = require("./general-page-session");
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");

const { GeneralStatusController } = require("./general-status-controller");
const { GeneralServiceController } = require("./general-service-controller");
const { supportsScriptMode } = require("../../../shared/core/clash-core/core-capabilities");
const { resolveTapMode } = require("../../../shared/core/network/legacy-tap-policy");
const { GeneralConfigController } = require("./general-config-controller");

const {
    DEFAULT_YAML_MIXIN: DEFAULT_MIXIN,
    DEFAULT_CODE_MIXIN: DEFAULT_MIXIN_CODE
} = require("../../../shared/core/config/mixin-defaults");

// Vue binds these explicitly named adapters to the current component instance.
/** @typedef {import("./general-page-types").GeneralView} GeneralView */
/**
 * @template {object} T
 * @param {(view:GeneralView)=>T} ownerFor
 * @param {(keyof T)[]} names
 */
function adaptNamedMethods(ownerFor, names) {
    return Object.fromEntries(
        names.map((name) => [
            name,
            /** @this {GeneralView} @param {unknown[]} args */ function (...args) {
                const owner = ownerFor(this);
                const method = owner[name];
                if (typeof method !== "function") throw TypeError("Unknown general action");
                return Reflect.apply(method, owner, args);
            }
        ])
    );
}

/** @param {import("./general-page-types").WorkflowInputs} options */
function createGeneralPageWorkflow({
    getLanguage,
    path,
    moment,
    yaml,
    terminal,
    coreConfigRepository,
    electron,
    cache,
    keys,
    getNetworkInterfaces,
    getTapInstalled = async () => false,
    getNetworkDiagnostics = () => [],
    platform,
    connectedStatus,
    service,
    firewall,
    utilities,
    checkMixedPort,
    schedule = setTimeout,
    repeat = setInterval
}) {
    const statusOwners = new WeakMap(),
        serviceOwners = new WeakMap(),
        configOwners = new WeakMap(),
        sessions = new WeakMap();
    /** @param {GeneralView} view @returns {GeneralPageSession} */
    function sessionFor(view) {
        let session = sessions.get(view);
        if (!session) {
            session = new GeneralPageSession(view);
            sessions.set(view, session);
        }
        return session;
    }
    /** @param {GeneralView} view @returns {GeneralStatusController} */
    function statusFor(view) {
        let owner = statusOwners.get(view);
        if (!owner) {
            owner = new GeneralStatusController(view, {
                getTapInstalled,
                platform,
                service,
                firewall,
                connectedStatus,
                coreConfigRepository,
                moment
            });
            statusOwners.set(view, owner);
        }
        return owner;
    }
    /** @param {GeneralView} view @returns {GeneralServiceController} */
    function serviceFor(view) {
        let owner = serviceOwners.get(view);
        if (!owner) {
            owner = new GeneralServiceController(view, service);
            serviceOwners.set(view, owner);
        }
        return owner;
    }
    /** @param {GeneralView} view @returns {GeneralConfigController} */
    function configFor(view) {
        let owner = configOwners.get(view);
        if (!owner) {
            owner = new GeneralConfigController(view, {
                path,
                updateYaml: (file, key, value) => utilities.updateYaml(file, key, value),
                checkMixedPort,
                schedule,
                firewall,
                cache,
                autoLaunchKey: keys?.AUTO_LAUNCH,
                reportAutoLaunchFailure: () =>
                    utilities.showMessageBox({ type: "error", message: getLanguage().failed() })
            });
            configOwners.set(view, owner);
        }
        return owner;
    }
    const data = () => ({
        iconPath: "static/imgs/logo2.png",
        title: "Clash for Windows",
        isAllowLan: false,
        bindAddress: "",
        port: 0,
        logLevel: "unknow",
        isIPV6: false,
        geoipUpdateTime: "",
        geoipUpdating: false,
        systemProxyLoading: true,
        autoLaunch: cache.get(keys.AUTO_LAUNCH) || false,
        autoLaunchLoading: true,
        autoLaunchPending: false,
        protableMode: false,
        version: "",
        clashCoreVersion: "",
        serviceNeedUpdate: false,
        serviceChecking: true,
        tapChecking: true,
        firewallChecking: true,
        serviceDetails: { installed: null, reachable: null, managed: false, local: false, reason: "" },
        serviceDialogOpen: false,
        allowLanLoading: false,
        ipv6Loading: false,
        isTunSettingsVisible: false,
        isInterfacesVisible: false,
        isFetchingFirewallRule: false,
        isResetDNSSettingsVisible: false,
        isTapManagementVisible: false,
        tapInstalled: null
    });

    const watch = {
        /** @this {GeneralView} */
        status() {
            this.setupSwitches();
        },
        /** @this {GeneralView} @param {number} value */
        mixedPort(value) {
            if (value) this.port = value;
        },
        /** @this {GeneralView} @param {unknown} value */
        isWindowShow(value) {
            if (value) {
                this.setupComponent();
                this.setupSwitches();
            }
        },
        /** @this {GeneralView} @param {unknown} value */
        "homeState.coreRestorePending"(value) {
            if (!value) {
                this.refreshServiceStatus();
                this.refreshFirewallStatus();
            }
        },
        /** @this {GeneralView} */
        confData() {
            this.setupComponent();
        },
        /** @this {GeneralView} @param {unknown} value */
        "homeState.coreStatusPending"(value) {
            if (!value) this.setupComponent();
        },
        /** @this {GeneralView} @param {unknown} value */
        clashStatus(value) {
            this.invalidateCoreVersion();
            if (value === connectedStatus) this.setupComponent();
        },
        /** @this {GeneralView} */
        "settings.proxyCore"() {
            sessionFor(this).invalidate();
            this.invalidateCoreVersion();
            this.refreshFirewallStatus();
        },
        /** @this {GeneralView} */
        isLocalMode() {
            this.refreshFirewallStatus();
            this.refreshServiceStatus();
        },
        /** @this {GeneralView} @param {unknown} value */
        "homeState.isCoreRestarting"(value) {
            if (value) this.invalidateCoreVersion();
            else this.refreshFirewallStatus();
        },
        /** @this {GeneralView} */
        async clashPath() {
            sessionFor(this).invalidate();
            await Promise.all([this.refreshServiceStatus(), this.refreshTapStatus(), this.refreshFirewallStatus()]);
        },
        /** @this {GeneralView} */
        async filesPath() {
            await Promise.all([this.refreshServiceStatus(), this.refreshTapStatus(), this.refreshFirewallStatus()]);
        }
    };

    const computed = {
        /** @this {GeneralView} */
        serviceModeText() {
            const labels = getLanguage(),
                state = this.serviceDetails;
            if (state.managed && this.serviceNeedUpdate) return `${labels.serviceCoreManaged()} · ${labels.update()}`;
            return state.managed
                ? labels.serviceCoreManaged()
                : state.local
                  ? labels.serviceCoreLocal()
                  : labels.serviceCoreUnconfirmed();
        },
        /** @this {GeneralView} */
        serviceModeColor() {
            const state = this.serviceDetails;
            if (state.managed) return this.serviceNeedUpdate ? "#d28a13" : "#41b883";
            return state.installed ? "#DE5034" : "#b3b3b3";
        },
        /** @this {GeneralView} */
        scriptModeVisible() {
            return supportsScriptMode(this.settings.proxyCore);
        },
        /** @this {GeneralView} */
        proxyBusy() {
            return this.homeState.proxyBusy;
        },
        /** @this {GeneralView} */
        coreErrorVisible() {
            return !this.homeState.coreStatusPending && this.clashStatus !== connectedStatus;
        },
        /** @this {GeneralView} */
        tunLoading() {
            return this.homeState.proxyOperation === "tun" || !!(this.isTunEnable && this.homeState.coreRestorePending);
        },
        /** @this {GeneralView} */
        mixinLoading() {
            return (
                this.homeState.proxyOperation === "mixin" || !!(this.isMixinEnable && this.homeState.coreRestorePending)
            );
        },
        /** @this {GeneralView} */
        tapLoading() {
            return this.homeState.proxyOperation === "tap";
        },
        /** @this {GeneralView} */
        legacyTapMode() {
            return resolveTapMode(this.settings);
        },
        /** @this {GeneralView} */
        networkStateKnown() {
            return this.clashStatus === connectedStatus && Object.keys(this.currentProfilePayload || {}).length > 0;
        },
        /** @this {GeneralView} */
        networkWarnings() {
            return this.networkStateKnown ? getNetworkDiagnostics(this) : [];
        },
        /** @this {GeneralView} */
        systemProxyBusy() {
            return this.systemProxyLoading || this.homeState.proxyOperation === "system";
        },
        /** @this {GeneralView} */
        autoLaunchHint() {
            const labels = getLanguage();
            return platform.isMacOS()
                ? labels.startWithMacOS()
                : platform.isWindows()
                  ? labels.startWithWindows()
                  : platform.isLinux()
                    ? labels.startWithLinux()
                    : undefined;
        },
        /** @this {GeneralView} */
        isShowNewIcon() {
            const show = this.settings.showNewVersionIcon ?? true;
            return show && this.homeState.newVersionInfo.url;
        }
    };

    /** @typedef {import("./general-page-types").GeneralDependencies & import("./general-page-types").WorkflowInputs} GeneralDependencies */
    /** @type {GeneralDependencies} */ const dependencies = {
        getLanguage,
        path,
        moment,
        yaml,
        terminal,
        coreConfigRepository,
        electron,
        cache,
        keys,
        getNetworkInterfaces,
        getTapInstalled,
        getNetworkDiagnostics,
        platform,
        connectedStatus,
        service,
        firewall,
        utilities,
        checkMixedPort,
        schedule,
        repeat,
        statusFor,
        serviceFor,
        configFor,
        sessionFor
    };
    /** @template {object} T @param {new (view:GeneralView,deps:GeneralDependencies)=>T} Type @returns {(view:GeneralView)=>T} */
    function ownerFor(Type) {
        /** @type {WeakMap<GeneralView,T>} */ const owners = new WeakMap();
        return (view) => {
            let owner = owners.get(view);
            if (!owner) {
                owner = new Type(view, dependencies);
                owners.set(view, owner);
            }
            return owner;
        };
    }
    const methods = Object.assign(
        {},
        adaptNamedMethods(ownerFor(GeneralNetworkActions), [
            "handleTapModeChange",
            "handleTapMulticastChange",
            "refreshTapStatus",
            "refreshFirewallStatus",
            "handleAddFirewallRules",
            "handleMixinSwitchClick",
            "handleTunSwitchClick",
            "handleSystemProxySwitchClick",
            "installTapDevice",
            "handleTapManagementAction"
        ]),
        adaptNamedMethods(ownerFor(GeneralServiceActions), [
            "serviceStatusMessage",
            "refreshServiceStatus",
            "installService",
            "applyServiceChange"
        ]),
        adaptNamedMethods(ownerFor(GeneralConfigurationActions), [
            "handleEditMixin",
            "handleEditSSIDStrategyText",
            "handleAllowLANChange",
            "handleIPV6Change",
            "handleEditLogLevel",
            "handleAutoLaunchSwitchClick",
            "handleEditMixedPort",
            "handleEditBindAddress",
            "setupSwitches",
            "setupComponent",
            "invalidateCoreVersion",
            "fetchCoreVersion"
        ]),
        adaptNamedMethods(ownerFor(GeneralNavigationActions), [
            "handleTitleClick",
            "handleShowDNSQueryDialog",
            "handleShowScriptTestDialog",
            "handlePreviewCurrentPayload",
            "openCmdWithProxy",
            "handleCopyControllerURL",
            "spawnLoopback",
            "openGithubRelease",
            "handleHomeDirectoryOpen",
            "handlePortClick"
        ]),
        adaptNamedMethods(ownerFor(GeneralMaintenanceActions), [
            "handleGeoipDatabaseUpdate",
            "autoFix",
            "updateGeoipDB"
        ])
    );

    async function mounted() {
        /* Route entry owns asynchronous setup; no additional mounted work is required. */
    }

    /** @param {unknown} _to @param {unknown} _from @param {(enter:(vm:GeneralView)=>Promise<void>)=>void} next */
    function beforeRouteEnter(_to, _from, next) {
        next(async (vm) => {
            const session = sessionFor(vm);
            session.resume();
            const current = session.capture();
            statusFor(vm).resume();
            const version = await electron.ipcRenderer.invoke(IPC_CHANNELS.APP, "getVersion");
            if (!current()) return;
            vm.version = `v${version}`;
            void vm.refreshFirewallStatus();
            await vm.refreshServiceStatus();
            if (!current()) return;
            vm.setupComponent();
            schedule(() => {
                if (current()) vm.setupSwitches();
            }, 1);
        });
    }

    /** @this {GeneralView} @param {unknown} _to @param {unknown} _from @param {()=>void} next */
    function beforeRouteLeave(_to, _from, next) {
        sessionFor(this).retire();
        statusOwners.get(this)?.retire();
        next();
    }
    /** @this {GeneralView} */
    function beforeUnmount() {
        sessionFor(this).retire();
        statusOwners.get(this)?.retire();
    }

    return { data, watch, computed, methods, mounted, beforeRouteEnter, beforeRouteLeave, beforeUnmount };
}

module.exports = { DEFAULT_MIXIN, DEFAULT_MIXIN_CODE, createGeneralPageWorkflow };
