// @ts-check
"use strict";

/** @typedef {import("./page-views").HomePageView} HomeWorkflowHost */
/** @param {HomeWorkflowHost} home */
function createHomeWorkflowCapabilities(home) {
    // Getters keep the Vue instance's reactive state live across cached routes.
    const state = {
        get proxyBusy() {
            return home.proxyBusy;
        },
        get proxyOperation() {
            return home.proxyOperation;
        },
        get proxyTarget() {
            return home.proxyTarget;
        },
        get coreRestorePending() {
            return home.coreRestorePending;
        },
        get coreStatusPending() {
            return home.coreStatusPending;
        },
        get isCoreRestarting() {
            return home.isCoreRestarting;
        },
        get newVersionInfo() {
            return home.newVersionInfo;
        },
        get tunSettings() {
            return home.tunSettings;
        },
        get mode() {
            return home.mode;
        },
        get tapActive() {
            return !!home.tun2socks;
        }
    };
    const operations = {
        runProxyOperation: (/** @type {Parameters<HomeWorkflowHost["runProxyOperation"]>} */ ...args) =>
            home.runProxyOperation(...args),
        requestProfileToggle: (/** @type {Parameters<HomeWorkflowHost["requestProfileToggle"]>} */ ...args) =>
            home.requestProfileToggle(...args),
        requestSystemProxy: (/** @type {Parameters<HomeWorkflowHost["requestSystemProxy"]>} */ ...args) =>
            home.requestSystemProxy(...args),
        requestRoutingMode: (/** @type {Parameters<HomeWorkflowHost["requestRoutingMode"]>} */ ...args) =>
            home.requestRoutingMode(...args),
        requestProfileSelection: (/** @type {Parameters<HomeWorkflowHost["requestProfileSelection"]>} */ ...args) =>
            home.requestProfileSelection(...args),
        refreshProfile: (/** @type {Parameters<HomeWorkflowHost["refreshProfile"]>} */ ...args) =>
            home.refreshProfile(...args),
        refreshTapAfterSetup: (/** @type {Parameters<HomeWorkflowHost["refreshTapAfterSetup"]>} */ ...args) =>
            home.refreshTapAfterSetup(...args),
        setupTapDevice: (/** @type {Parameters<HomeWorkflowHost["setupTapDevice"]>} */ ...args) =>
            home.setupTapDevice(...args),
        setSSIDOptions: (/** @type {Parameters<HomeWorkflowHost["setSSIDOptions"]>} */ ...args) =>
            home.setSSIDOptions(...args),
        handlerRestartClash: (/** @type {Parameters<HomeWorkflowHost["handlerRestartClash"]>} */ ...args) =>
            home.handlerRestartClash(...args),
        checkForUpdate: (/** @type {Parameters<HomeWorkflowHost["checkForUpdate"]>} */ ...args) =>
            home.checkForUpdate(...args),
        persistSelectedProxy: (/** @type {Parameters<HomeWorkflowHost["persistSelectedProxy"]>} */ ...args) =>
            home.persistSelectedProxy(...args),
        breakConnections: (/** @type {Parameters<HomeWorkflowHost["breakConnections"]>} */ ...args) =>
            home.breakConnections(...args),
        switchMode: (/** @type {Parameters<HomeWorkflowHost["switchMode"]>} */ ...args) => home.switchMode(...args),
        showLogsFolder: (/** @type {Parameters<HomeWorkflowHost["showLogsFolder"]>} */ ...args) =>
            home.showLogsFolder(...args),
        quit: (/** @type {Parameters<HomeWorkflowHost["quit"]>} */ ...args) => home.quit(...args),
        retryProfiles: (/** @type {Parameters<HomeWorkflowHost["retryProfiles"]>} */ ...args) =>
            home.retryProfiles(...args),
        openProfilesFolder: (/** @type {Parameters<HomeWorkflowHost["openProfilesFolder"]>} */ ...args) =>
            home.openProfilesFolder(...args),
        retryServiceManagement: (/** @type {Parameters<HomeWorkflowHost["retryServiceManagement"]>} */ ...args) =>
            home.retryServiceManagement(...args),
        invalidateProfileRefresh: () => home.invalidateProfileRefresh(),
        /** @param {(() => Promise<boolean | void>) | undefined} handler */
        setDirectoryRecoveryExit: (handler) => home.setDirectoryRecoveryExit(handler),
        /** @param {string} value */
        setServiceOperation: (value) => {
            home.serviceOperation = value;
        },
        /** @param {Record<string, unknown>} config */
        stopForProfileDirectory: async (config) => {
            await home.killClashCore();
            await home.killSpawned(home.tun2socks);
            home.tun2socks = null;
            await home.resetDNS();
            if (!home.isSystemProxyOn) return false;
            if (!(await home.$setSystemProxy(false, config))) throw new Error("Proxy cleanup failed");
            return true;
        },
        /** @param {Record<string, unknown>} config */
        restoreSystemProxy: async (config) => {
            const restored = await home.$setSystemProxy(true, config).catch(() => false);
            home.setIsSystemProxyOn({ isOn: !!restored });
            return restored;
        }
    };
    return { cfwHomeState: Object.freeze(state), cfwHomeOperations: Object.freeze(operations) };
}

module.exports = { createHomeWorkflowCapabilities };
