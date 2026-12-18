// @ts-check
"use strict";
const { ProfileStartup } = require("./profile-startup");
/**
 * @typedef {Pick<import("./page-options").HomePageDependencies,
 * "createRendererConfiguration" | "refreshRendererProfile" | "invalidateRendererProfile" |
 * "profileFiles" | "getLanguage" | "yaml" | "runtimeProcess" | "profileNetworkEffects" |
 * "runMixin" | "hash" | "getPort" | "logger" | "httpClient" | "notify">} Dependencies
 */
/** @param {Dependencies} dependencies @param {(home:import("./home-runtime").HomeRuntimeHost)=>import("./home-runtime").HomeRuntime} runtime @param {import("./page-options").HomeRefreshDependencies["setDns"]} setDns */
function createProfileMethods(dependencies, runtime, setDns) {
    const {
        createRendererConfiguration,
        refreshRendererProfile,
        getLanguage,
        yaml,
        runtimeProcess,
        hash,
        getPort,
        logger,
        httpClient,
        notify
    } = dependencies;
    return {
        /** @this {import("./page-views").HomePageView} */
        invalidateProfileRefresh() {
            this.profileApplyRevision = (this.profileApplyRevision || 0) + 1;
            dependencies.invalidateRendererProfile?.(this);
        },
        /** @this {import("./page-views").HomePageView} */
        async refreshProfile({ initializing = false } = {}) {
            if (this.serviceOperation) return { success: false, message: null };
            // Initial settings/watchers share the startup owner's final apply.
            if (this.isInitializing && !initializing) return runtime(this).coordination.result(this);
            const revision = (this.profileApplyRevision = (this.profileApplyRevision || 0) + 1);
            this.profileApplyCount = (this.profileApplyCount || 0) + 1;
            const labels = getLanguage();
            try {
                // Accepted settings edits must reach durable storage before Core sees them.
                if (this.flushSettings) await this.flushSettings();
                if (this.stopping || revision !== this.profileApplyRevision)
                    return { success: false, message: null, superseded: true };
                return await refreshRendererProfile(this, {
                    yaml,
                    platform: runtimeProcess.platform,
                    profileNetworkEffects: dependencies.profileNetworkEffects,
                    runMixin: dependencies.runMixin,
                    readProfileSource: dependencies.profileFiles?.readProfile,
                    getLanguage,
                    hash,
                    setDns,
                    getPort,
                    onDisconnectCleanupError: () =>
                        logger.warn("Could not close all existing connections after disabling the proxy"),
                    onTiming: (stage, milliseconds) => logger.info?.(`Profile apply ${stage}: ${milliseconds}ms`),
                    mixinHelpers: {
                        axios: httpClient,
                        yaml,
                        notify: (title, body = "", silent = true) => notify(title, body, { silent })
                    },
                    messages: {
                        tunInterface: labels.tunModeEnableButIssue(),
                        tapInterface: labels.modeTAPEnableNoINthisYAML()
                    }
                });
            } finally {
                this.profileApplyCount -= 1;
            }
        },

        /** @this {import("./page-views").HomePageView} */
        createConfigurationRuntime() {
            return createRendererConfiguration(this);
        },
        /** @this {import("./page-views").HomePageView} */
        loadConfData() {
            return this.createConfigurationRuntime().load();
        },
        /** @this {import("./page-views").HomePageView} */
        initConfigFolder() {
            return this.createConfigurationRuntime().initialize();
        },
        /** @this {import("./page-views").HomePageView} */
        initProfilesFolder() {
            return this.createConfigurationRuntime().initializeProfiles();
        },
        /** @this {import("./page-views").HomePageView} */
        async retryProfiles() {
            return new ProfileStartup({
                initialize: () => this.initProfilesFolder(),
                load: () => this.loadProfiles(),
                publishRecovery: (recovery) => this.setProfilesRecovery({ recovery })
            }).prepare();
        },
        /** @this {import("./page-views").HomePageView} */
        reviewProfiles() {
            return this.$router.replace({ path: "/home/server" }).catch(() => {
                /* The recovery page may already be selected. */
            });
        },
        /** @this {import("./page-views").HomePageView} */
        openProfilesFolder() {
            return dependencies.profileFiles?.openDirectory(this.profilesPath);
        }
    };
}
module.exports = { createProfileMethods };
