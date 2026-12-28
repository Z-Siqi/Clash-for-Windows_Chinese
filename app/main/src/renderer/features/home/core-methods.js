// @ts-check
"use strict";

/** @typedef {Pick<import("./page-options").HomePageDependencies, "createClashCoreRuntime"|"createTunRuntime"|"refreshTapRuntime"|"getLanguage"|"showMessageBox">} Dependencies */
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
        async setupTapDevice(install = true) {
            const { clashApi, profilesPath, coreRunRevision, profileApplyRevision, tun2socks: previous } = this;
            const current = () =>
                !this.stopping &&
                this.clashApi === clashApi &&
                this.profilesPath === profilesPath &&
                this.coreRunRevision === coreRunRevision &&
                this.profileApplyRevision === profileApplyRevision;
            if (!current()) return { superseded: true };
            let result;
            try {
                result = await this.createTunRuntime().setupTapDevice(install);
            } catch (error) {
                if (!current() || this.tun2socks !== previous) return { superseded: true };
                throw error;
            }
            if (this.tun2socks !== previous) return { superseded: true };
            // A resolved driver operation starts only after the old native process stopped.
            if (
                typeof result === "boolean" ||
                (result && typeof result === "object" && "tapStopped" in result && result.tapStopped === true)
            )
                this.tun2socks = null;
            // General resumes on a later microtask. Keep this operation's
            // identity until it actually starts the post-install check.
            const released = this.tun2socks;
            return current()
                ? { result, canRefresh: () => current() && this.tun2socks === released }
                : { superseded: true };
        },
        /** @this {import("./page-views").HomePageView} */
        refreshTapAfterSetup(
            /** @type {boolean | undefined} */ installed,
            /** @type {()=>boolean} */ current = () => true
        ) {
            return refreshTapRuntime(this, { installed, current });
        },
        /** @this {import("./page-views").HomePageView} @param {number} port */
        async rebindActiveTap(port) {
            if (!this.tun2socks) return;
            const { coreRunRevision, profileApplyRevision, profilesPath, clashApi } = this;
            const current = () =>
                !this.stopping &&
                this.mixedPort === port &&
                this.coreRunRevision === coreRunRevision &&
                this.profileApplyRevision === profileApplyRevision &&
                this.profilesPath === profilesPath &&
                this.clashApi === clashApi;
            if (!current()) return;
            const result = await refreshTapRuntime(this, { rebind: true, current }).catch(() => null);
            if (result?.success || result?.superseded || !current()) return;
            // Core and the startup file already agree. A failed TAP restart
            // must not be reported as a failed port write or trigger a rollback.
            const labels = dependencies.getLanguage();
            await dependencies
                .showMessageBox({
                    type: "warning",
                    message: labels.mixedPortTapFailed(),
                    buttons: [labels.ok()]
                })
                .catch(() => {
                    // A closed dashboard cannot display the warning.
                });
        },
        /** @this {import("./page-views").HomePageView} @param {{isCurrent?: () => boolean, signal?: AbortSignal, allowMulticast?: boolean}} [options] */
        async spawnTun2socks({ isCurrent, signal, allowMulticast } = {}) {
            allowMulticast = allowMulticast ?? this.settings.tapAllowMulticast === true;
            let owned = this.tun2socks;
            const current = () => !signal?.aborted && isCurrent?.() !== false && this.tun2socks === owned;
            if (!current()) return false;
            const process = await this.createTunRuntime().spawnTun2socks({
                mixedPort: this.mixedPort,
                allowMulticast,
                isCurrent: current,
                signal,
                adopt: (handle) => {
                    this.tun2socks = handle;
                    // Vue may wrap the handle, so compare the value actually stored.
                    owned = this.tun2socks;
                }
            });
            return current() && !!process;
        },
        /** @this {import("./page-views").HomePageView} */
        killSpawned(/** @type {{pid?: number} | null} */ _processHandle) {
            return this.createTunRuntime().killSpawned();
        }
    };
}
module.exports = { createCoreMethods };
