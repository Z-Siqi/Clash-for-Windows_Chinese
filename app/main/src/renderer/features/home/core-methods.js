// @ts-check
"use strict";

/** @typedef {Pick<import("./page-options").HomePageDependencies, "createClashCoreRuntime"|"createTunRuntime"|"refreshTapRuntime">} Dependencies */
/** @param {Dependencies} dependencies  */
function createCoreMethods(dependencies) {
    const { createClashCoreRuntime, createTunRuntime, refreshTapRuntime } = dependencies;
    return {
        /** @this {import("./page-views").HomePageView} */
        createClashCoreRuntime() {
            return createClashCoreRuntime();
        },

        /** @this {import("./page-views").HomePageView} */
        async retryServiceManagement() {
            if (this.proxyBusy) return false;
            this.setIsLocalMode({ isLocal: false });
            // The existing lifecycle queue owns local termination and the
            // new managed launch; an uncertain stop blocks replacement.
            return this.handlerRestartClash({});
        },

        /** @this {import("./page-views").HomePageView} */
        createTunRuntime() {
            return createTunRuntime();
        },
        /** @this {import("./page-views").HomePageView} */
        setupTapDevice(install = true) {
            return this.createTunRuntime().setupTapDevice(install);
        },
        /** @this {import("./page-views").HomePageView} */
        refreshTapAfterSetup(/** @type {boolean | undefined} */ installed) {
            return refreshTapRuntime(this, installed);
        },
        /** @this {import("./page-views").HomePageView} @param {{isCurrent?: () => boolean, signal?: AbortSignal, allowMulticast?: boolean}} [options] */
        async spawnTun2socks({ isCurrent, signal, allowMulticast } = {}) {
            allowMulticast = allowMulticast ?? this.settings.tapAllowMulticast === true;
            this.tun2socks = null;
            this.tun2socks = await this.createTunRuntime().spawnTun2socks({
                mixedPort: this.mixedPort,
                allowMulticast,
                isCurrent,
                signal
            });
        },
        /** @this {import("./page-views").HomePageView} */
        killSpawned(/** @type {{pid?: number} | null} */ _processHandle) {
            return this.createTunRuntime().killSpawned();
        }
    };
}
module.exports = { createCoreMethods };
