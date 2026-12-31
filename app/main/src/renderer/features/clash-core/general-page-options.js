// @ts-check
"use strict";

const { createGeneralNetworkMethods } = require("./general-network-actions");
const { createGeneralServiceMethods } = require("./general-service-actions");
const { createGeneralConfigurationMethods } = require("./general-configuration-actions");
const { createGeneralNavigationMethods } = require("./general-navigation-actions");
const { createGeneralMaintenanceMethods } = require("./general-maintenance-actions");
const { GeneralPageSession } = require("./general-page-session");
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { parsePort } = require("../../../shared/core/network/tcp-port");

const { GeneralStatusController } = require("./general-status-controller");
const { GeneralServiceController } = require("./general-service-controller");
const { supportsScriptMode } = require("../../../shared/core/clash-core/core-capabilities");
const { resolveTapMode } = require("../../../shared/core/network/legacy-tap-policy");
const { GeneralConfigController } = require("./general-config-controller");

/** @typedef {import("./general-page-types").GeneralView} GeneralView */

/** @param {import("./general-page-types").GeneralOptionsInputs} options */
function createGeneralPageOptions({
    getLanguage,
    openHome,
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
                updateYaml: (...args) => utilities.updateYaml(...args),
                readMixedPort: async (home) => (await coreConfigRepository.load(home))["mixed-port"],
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
        isMihomoRuntimeVisible: false,
        isInterfacesVisible: false,
        isFetchingFirewallRule: false,
        isResetDNSSettingsVisible: false,
        isTapManagementVisible: false,
        tapInstalled: null,
        reportedTun: null
    });

    /** @this {GeneralView} */
    function closeRuntime() {
        this.isMihomoRuntimeVisible = false;
    }
    const watch = {
        currentProfilePayload: closeRuntime,
        proxyBusy: closeRuntime,
        "homeState.coreRunRevision": closeRuntime,
        /** @this {GeneralView} */
        tunReportTarget() {
            return statusFor(this).refreshTunStatus();
        },
        /** @this {GeneralView} */
        status() {
            this.setupSwitches();
        },
        /** @this {GeneralView} @param {number} value */
        mixedPort(value) {
            if (value) this.port = value;
        },
        /** @this {GeneralView} @param {number|undefined} value */
        "homeState.recoveringMixedPort"(value) {
            // A live listener can differ from config.yaml after a failed save.
            // Updating the saved configuration would also reset the system proxy.
            const active = value === 0 || value === -1 ? value : parsePort(value);
            if (active !== null) this.port = active;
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
            closeRuntime.call(this);
            this.invalidateCoreVersion();
            if (value === connectedStatus) this.setupComponent();
        },
        /** @this {GeneralView} */
        "settings.proxyCore"() {
            closeRuntime.call(this);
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
            const status = this.homeState.profileActivation;
            return (
                this.clashStatus === connectedStatus &&
                !!status?.runningTime &&
                !["unknown", "applying", "partial"].includes(status.phase) &&
                Object.keys(this.currentProfilePayload || {}).length > 0
            );
        },
        /** @this {GeneralView} */
        networkProfile() {
            return this.networkStateKnown ? this.currentProfilePayload : null;
        },
        /** @this {GeneralView} */
        tunReportTarget() {
            if (this.networkProfile) return this.networkProfile;
            // A temporary Wi-Fi preference can turn the switch off while the
            // core still reports TUN on. That read cannot verify a profile.
            const status = this.homeState.profileActivation;
            return !this.isTunEnable &&
                this.clashStatus === connectedStatus &&
                status?.phase === "unknown" &&
                status.coreRevision === this.homeState.coreRunRevision
                ? status
                : null;
        },
        /** @this {GeneralView} */
        tunReportLabel() {
            const labels = getLanguage();
            if (this.reportedTun == null) return labels.networkCoreTunUnknown();
            return this.reportedTun ? labels.networkCoreTunOn() : labels.networkCoreTunOff();
        },
        /** @this {GeneralView} */
        tunReportWarning() {
            if (!this.tunReportTarget || this.reportedTun == null) return "";
            if (this.reportedTun === !!this.networkProfile?.tun?.enable) return "";
            return this.reportedTun ? "networkTunStillActive" : "networkTunNotActive";
        },
        /** @this {GeneralView} */
        tunNotice() {
            const labels = getLanguage();
            if (!this.networkProfile) return this.tunReportWarning ? labels.tunUnknownOn() : "";
            if (this.tunReportWarning) return this.reportedTun ? labels.tunStillOn() : labels.tunStillOff();
            if (!this.tunLoading && this.isTunEnable !== !!this.networkProfile.tun?.enable) {
                if (this.homeState.profileActivation?.wifiTunPending) return labels.tunWifiPending();
                return this.isTunEnable ? labels.tunDisabledByMixin() : labels.tunEnabledByConfig();
            }
            return "";
        },
        /** @this {GeneralView} */
        networkWarnings() {
            if (!this.networkStateKnown) return [];
            const warnings = getNetworkDiagnostics(this).map((key) =>
                this.homeState.profileActivation?.wifiTunPending &&
                ["networkTunOverridden", "networkTunFromProfile"].includes(key)
                    ? "profileWifiTunPending"
                    : key
            );
            return this.tunReportWarning ? [this.tunReportWarning, ...warnings] : warnings;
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

    const methods = {
        ...createGeneralNetworkMethods({
            cache,
            configFor,
            getLanguage,
            keys,
            platform,
            sessionFor,
            statusFor,
            utilities
        }),
        ...createGeneralServiceMethods({ getLanguage, platform, serviceFor, sessionFor, statusFor }),
        ...createGeneralConfigurationMethods({ configFor, getLanguage, sessionFor, statusFor }),
        ...createGeneralNavigationMethods({
            cache,
            electron,
            getLanguage,
            getNetworkInterfaces,
            openHome,
            keys,
            platform,
            sessionFor,
            terminal,
            utilities,
            yaml
        }),
        ...createGeneralMaintenanceMethods({ cache, coreConfigRepository, getLanguage, keys, platform, sessionFor })
    };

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
        closeRuntime.call(this);
        sessionFor(this).retire();
        statusOwners.get(this)?.retire();
        next();
    }
    /** @this {GeneralView} */
    function beforeUnmount() {
        sessionFor(this).retire();
        statusOwners.get(this)?.retire();
    }

    return { data, watch, computed, methods, beforeRouteEnter, beforeRouteLeave, beforeUnmount };
}

module.exports = { createGeneralPageOptions };
