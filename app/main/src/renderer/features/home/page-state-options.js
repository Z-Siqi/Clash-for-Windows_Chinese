// @ts-check
"use strict";

/**
 * @typedef {object} HomeViewState
 * @property {{unavailable?: boolean} | null} profilesRecovery
 * @property {boolean} isInitializing
 * @property {boolean} isCoreRestarting
 * @property {boolean} isLaunching
 * @property {string} serviceOperation
 * @property {boolean} coreRestorePending
 * @property {number} profileApplyCount
 * @property {string} proxyOperation
 * @property {boolean} isResolvingMixedPortConflict
 * @property {{interfaceName?: string}} settings
 * @property {string} detectedInterfaceName
 * @property {string | number | symbol} clashStatus
 */
/**
 * @typedef {object} HomeViewDependencies
 * @property {{CONNECTED: string | number | symbol, DISCONNECTED: string | number | symbol}} connectionStatus
 * @property {() => {profilesUnavailable: () => string, profilesRecovered: () => string,
 * profilesRecoveryTitle: () => string, serviceRestarting: () => string, serviceApplying: () => string,
 * profileDirectoryRecoveryFailed: () => string, exitApplication: () => string, connected: () => string,
 * disconnected: () => string}} getLanguage
 */

/** @param {HomeViewDependencies} dependencies */
function createHomeStateOptions({ getLanguage, connectionStatus }) {
    return {
        data() {
            return {
                stopping: false,
                clash: null,
                userPath: "",
                clashRestfulPort: null,
                clashRestfulSecret: "",
                newVersionInfo: {},
                showError: false,
                showStartup: false,
                portableMode: false,
                startTime: null,
                tun2socks: null,
                networkInterfaces: [],
                configFileWatcher: null,
                profileUpdateFailed: {},
                failedProfileTimes: [],
                shortcuts: {},
                menuKeyboardClickTimes: 0,
                isUserDNSChanged: false,
                isResolvingMixedPortConflict: false,
                isCoreRestarting: false,
                isInitializing: true,
                coreRunRevision: 0,
                proxyOperation: "",
                proxyTarget: null,
                proxyRequestId: null,
                modeChangeTask: null,
                modeWritePending: false,
                applyingProfileMode: false,
                profileApplyCount: 0,
                profileActivation:
                    /** @type {import("../../../shared/core/network/profile-refresh-state").ProfileActivation|null} */ (
                        null
                    ),
                profileApplyRevision: 0,
                isDetectingProfileInterface: false,
                serviceOperation: "",
                restoringAppliedProfileState: false,
                clashMixedPort: -1
            };
        },
        computed: {
            /** @this {import("./page-views").HomePageView} */
            profileToReconcile() {
                // The queue may read the startup index back while a click is
                // still applying. React when both facts are available, in either order.
                if (this.$store.state.app.profileSelectionUnconfirmed !== false) return;
                return this.profileActivation?.phase === "unconfirmed" ? this.profileActivation : undefined;
            },
            /** @this {HomeViewState} */
            profilesRecoveryHint() {
                return this.profilesRecovery?.unavailable
                    ? getLanguage().profilesUnavailable()
                    : getLanguage().profilesRecovered();
            },
            /** @this {HomeViewState} */
            profilesRecoveryAction() {
                return getLanguage().profilesRecoveryTitle();
            },
            /** @this {HomeViewState} */
            coreRestorePending() {
                return !!(this.isInitializing || this.isCoreRestarting || this.isLaunching || this.serviceOperation);
            },
            /** @this {HomeViewState} */
            coreStatusPending() {
                return this.coreRestorePending || this.profileApplyCount > 0;
            },
            /** @this {HomeViewState} */
            serviceOperationHint() {
                return this.serviceOperation === "recovery"
                    ? getLanguage().profileDirectoryRecoveryFailed()
                    : this.serviceOperation === "restarting"
                      ? getLanguage().serviceRestarting()
                      : getLanguage().serviceApplying();
            },
            directoryRecoveryExitLabel() {
                return getLanguage().exitApplication();
            },
            /** @this {HomeViewState} */
            proxyBusy() {
                return !!(
                    this.proxyOperation ||
                    this.profileApplyCount ||
                    this.serviceOperation ||
                    this.isInitializing ||
                    this.isCoreRestarting ||
                    this.isLaunching ||
                    this.isResolvingMixedPortConflict
                );
            },
            /** @this {HomeViewState} */
            finalInterfaceName() {
                return this.settings.interfaceName || this.detectedInterfaceName;
            },
            /** @this {HomeViewState} */
            statusHint() {
                if (this.clashStatus === connectionStatus.CONNECTED) return getLanguage().connected();
                if (this.clashStatus === connectionStatus.DISCONNECTED) return getLanguage().disconnected();
                return undefined;
            },
            /** @this {HomeViewState} */
            statusIcon() {
                return {
                    "clash-status-icon": true,
                    "clash-running": this.clashStatus === connectionStatus.CONNECTED,
                    "clash-stopped": this.clashStatus === connectionStatus.DISCONNECTED
                };
            }
        }
    };
}

module.exports = { createHomeStateOptions };
