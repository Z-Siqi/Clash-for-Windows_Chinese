// @ts-check
"use strict";
const { ProfileStartup } = require("./profile-startup");
const { trackProfileRefresh, profileRefreshTarget } = require("../../../shared/core/network/profile-refresh-state");
const { downloadFailure } = require("../../../shared/core/network/profile-download-failure");
// Only these fixed descriptions may reach the log. Transport errors can include request data.
const putFailureCategories = new Map([
    ["ECONNRESET", "connection interrupted"],
    ["EPIPE", "connection interrupted"],
    ["ECONNREFUSED", "connection refused"],
    ["ETIMEDOUT", "timeout"],
    ["ECONNABORTED", "timeout"],
    ["ERR_CANCELED", "canceled"],
    ["CFW_INVALID_CORE_RESPONSE", "invalid response"]
]);
/** @typedef {{initializing?:boolean,network?:boolean,disableStartupTun?:boolean,candidate?:import("../../../shared/core/network/profile-refresh-state").ProfileCandidate}} ProfileRefreshOptions */
/**
 * @typedef {Pick<import("./page-options").HomePageDependencies,
 * "createRendererConfiguration" | "refreshRendererProfile" | "invalidateRendererProfile" | "reviewPendingProfile" | "verifyProfileSource" | "recheckRunningProfile" |
 * "profileFiles" | "getLanguage" | "yaml" | "runtimeProcess" | "profileNetworkEffects" |
 * "runMixin" | "verifySavedMixin" | "hash" | "getPort" | "logger" | "httpClient" | "notify" | "pendingProxySelectionTime" | "sleep" | "connectionStatus">} Dependencies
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
    /** @param {"put"|"network"|"download"|"file"} event @param {unknown} [code] */
    function reportUnconfirmed(event, code) {
        try {
            const messages = {
                put: "Profile apply: Core PUT unconfirmed",
                network: "Profile review: network event deferred with unknown state",
                download: "Profile review: download deferred with unknown state",
                file: "Profile review: file event deferred with unknown state"
            };
            const category = typeof code === "string" && putFailureCategories.get(code);
            logger.warn(category ? `${messages[event]} - ${category}` : messages[event]);
        } catch {
            // Never forward request details or let a logging failure replace the result.
        }
    }
    return {
        /** @this {import("./page-views").HomePageView} @param {()=>boolean} current */
        recheckRunningProfile(current) {
            return dependencies.recheckRunningProfile(this, dependencies.profileFiles.readProfile, {
                current,
                message: getLanguage().profileFileChanged()
            });
        },
        /** @this {import("./page-views").HomePageView} @param {string} filename */
        captureFileReview(filename) {
            const active = this.profileActivation;
            if (
                active?.phase !== "applying" ||
                !active.pendingRefresh ||
                active.pendingTime !== filename ||
                (!this.isInitializing && !runtime(this).observers.wakePending)
            )
                return;
            // A read can emit a file event before the PUT settles but leave
            // the debounce running past its reply. Match that exact request.
            const { profileApplyRevision, clashApi, controllerPort } = this;
            const sameRequest = () =>
                !this.stopping &&
                !this.serviceOperation &&
                !this.isAppSuspend &&
                this.profileApplyRevision === profileApplyRevision &&
                this.clashApi === clashApi &&
                this.controllerPort === controllerPort &&
                this.coreRunRevision === active.coreRevision &&
                this.profilesPath === active.directory;
            const matchesFailure = () => {
                const status = this.profileActivation;
                return (
                    (status?.phase === "failed" || status?.phase === "partial") &&
                    status.runningTime === filename &&
                    sameRequest()
                );
            };
            const check = (/** @type {()=>boolean} */ pageCurrent) => {
                const current = () => pageCurrent() && sameRequest();
                if (!current()) return Promise.resolve(false);
                const status = this.profileActivation;
                // A rejected reload or a failed effect can leave this file
                // running. A notification for the same body must not retry it.
                if (status?.phase === "applying" || !status?.runningTime) return;
                if (status.runningTime !== filename) return Promise.resolve(false);
                return dependencies
                    .reviewPendingProfile(
                        this,
                        getLanguage().profileReadFailed(),
                        false,
                        undefined,
                        current,
                        matchesFailure() ? dependencies.profileFiles.reviewProfile : undefined
                    )
                    ?.then((decision) => decision === "reload" && current());
            };
            return { matchesFailure, check };
        },
        /** @this {import("./page-views").HomePageView} @param {{code?:string,targetTime?:string}} failure */
        async checkDownload(failure) {
            const { targetTime: time, code } = failure;
            if (!time || (code !== "CFW_PROFILE_METADATA_UNCONFIRMED" && code !== "CFW_PROFILE_DOWNLOAD_UNCONFIRMED"))
                return;
            const prior = this.profileActivation;
            const { profilesPath: directory, coreRunRevision: coreRevision, profileApplyRevision } = this;
            if (
                this.stopping ||
                prior?.phase === "applying" ||
                prior?.runningTime !== time ||
                prior.directory !== directory ||
                prior.coreRevision !== coreRevision
            )
                return;
            // A lost reply does not say whether a file was replaced. Reuse
            // the accepted source check, without running the profile again.
            const matches = await dependencies.verifyProfileSource(this, time, dependencies.profileFiles.readProfile);
            if (
                this.stopping ||
                this.profilesPath !== directory ||
                this.coreRunRevision !== coreRevision ||
                this.profileApplyRevision !== profileApplyRevision
            )
                return;
            const message = downloadFailure(getLanguage(), failure).message;
            if (!matches) {
                if (this.profileActivation === prior || this.profileActivation?.phase === "unknown") {
                    // Rechecking the file cannot restore a group, renew DHCP
                    // or retry cleanup for the still-running configuration.
                    const warnings = prior.warnings?.filter((item) => item !== message);
                    this.profileActivation = {
                        phase: "unknown",
                        directory,
                        coreRevision,
                        message,
                        ...(prior.unrestored?.length ? { unrestored: prior.unrestored } : {}),
                        ...(warnings?.length ? { warnings } : {})
                    };
                }
            } else if (this.profileActivation === prior && !prior.warnings?.includes(message)) {
                this.profileActivation = { ...prior, warnings: [...(prior.warnings || []), message] };
            }
        },
        /** @this {import("./page-views").HomePageView} @param {{time:string,patch:Record<string,unknown>,current:()=>boolean}} preference */
        patchProfile(preference) {
            return this.$store.dispatch("PATCH_PROFILE", {
                ...preference,
                verifySource: () =>
                    dependencies.verifyProfileSource(this, preference.time, dependencies.profileFiles.readProfile)
            });
        },
        /** @this {import("./page-views").HomePageView} */
        invalidateProfileRefresh() {
            this.profileApplyRevision = (this.profileApplyRevision || 0) + 1;
            dependencies.invalidateRendererProfile?.(this);
        },
        // Home applies the selected file. Subscription transfers belong to Profiles.updateSubscription.
        /** @this {import("./page-views").HomePageView} @param {ProfileRefreshOptions} [options] */
        async refreshProfile({ initializing = false, network = false, disableStartupTun = false, candidate } = {}) {
            if (this.serviceOperation) return { success: false, message: null };
            // Recovery keeps the switch on until the new PUT is accepted. A
            // connection event here must not resubmit the old enabled state.
            if (
                network &&
                this.profileApplyCount &&
                this.proxyOperation === "tun" &&
                this.proxyTarget === false &&
                this.isTunEnable
            )
                return { success: false, message: null, deferred: true };
            // Initial settings/watchers share the startup owner's final apply.
            if (this.isInitializing && !initializing) {
                if (!candidate) return runtime(this).coordination.result(this);
                const pending = this.profileActivation;
                const { time, directory, url } = candidate;
                const { clashApi, coreRunRevision, profileApplyRevision } = this;
                const deferred = { success: false, message: null, deferred: true };
                const entry = () => this.profiles?.files?.find((file) => file.time === time && file.url === url);
                const original = entry();
                if (
                    !original ||
                    pending?.phase !== "applying" ||
                    pending.pendingTime !== time ||
                    pending.directory !== directory ||
                    pending.coreRevision !== coreRunRevision ||
                    !this.profileApplyCount
                )
                    return deferred;
                // A matching download can share the first application. It is
                // not a startup preparation and must never enqueue another PUT.
                const headers = original.headers ?? "";
                const outcome = await runtime(this).coordination.result(this);
                if (!outcome || typeof outcome !== "object" || !("success" in outcome) || outcome.success !== true)
                    return deferred;
                const status = this.profileActivation;
                const current = () => {
                    const latest = entry();
                    return (
                        !this.stopping &&
                        latest &&
                        (latest.headers ?? "") === headers &&
                        this.profilesPath === directory &&
                        this.clashApi === clashApi &&
                        this.coreRunRevision === coreRunRevision &&
                        this.profileApplyRevision === profileApplyRevision &&
                        status === this.profileActivation &&
                        status?.phase === "applied" &&
                        status.directory === directory &&
                        status.coreRevision === coreRunRevision &&
                        status.runningTime === time
                    );
                };
                if (!current()) return deferred;
                const accepted = await dependencies.verifyProfileSource(
                    this,
                    time,
                    dependencies.profileFiles.readProfile
                );
                if (!accepted || !current()) return deferred;
                // A different download can own the successful startup state.
                // Its card must not inherit this operation's incomplete notice.
                return candidate.matchesDownload?.(accepted)
                    ? { success: true }
                    : { ...deferred, differentDownload: true };
            }
            // Observe the current write before reserving a replacement. Do not
            // put this wait in the write queue: the first apply must finish.
            const active = this.profileActivation;
            if (
                this.profileApplyCount &&
                active?.phase === "applying" &&
                active.pendingRefresh &&
                active.coreRevision === this.coreRunRevision &&
                active.directory === this.profilesPath &&
                (network ||
                    (candidate?.refreshOnly &&
                        candidate.directory === active.directory &&
                        candidate.time === active.pendingTime))
            ) {
                const { profileApplyRevision, clashApi, controllerPort } = this;
                const review = dependencies.reviewPendingProfile(
                    this,
                    getLanguage().profileReadFailed(),
                    network,
                    candidate?.matchesDownload
                );
                if (review) {
                    const decision = await review;
                    const deferred = { success: false, message: null, deferred: true };
                    if (
                        this.stopping ||
                        this.serviceOperation ||
                        this.profileApplyRevision !== profileApplyRevision ||
                        this.clashApi !== clashApi ||
                        this.controllerPort !== controllerPort ||
                        this.coreRunRevision !== active.coreRevision ||
                        this.profilesPath !== active.directory ||
                        (network && this.isAppSuspend) ||
                        (candidate &&
                            !this.profiles?.files?.some(
                                (file) => file.time === candidate?.time && file.url === candidate?.url
                            ))
                    )
                        return deferred;
                    if (decision === "deferred") {
                        if (this.profileActivation?.phase === "unknown")
                            reportUnconfirmed(network ? "network" : candidate?.matchesDownload ? "download" : "file");
                        return deferred;
                    }
                    if (decision === "verified") return { success: true };
                    if (decision === "different") return { ...deferred, differentDownload: true };
                }
            }
            // Reserving this refresh retires an unfinished proxy readback.
            // It can finish during the settings flush, before Core sees a PUT.
            /** @type {ReadonlyMap<string,string>|undefined} */
            let pendingProxyChoices;
            const pendingProxySelectionTime = dependencies.pendingProxySelectionTime?.(this.clashApi, (changes) => {
                pendingProxyChoices = changes;
            });
            // A refused candidate cannot retire the startup application. An
            // admitted replacement can stop pending effects before settings IO.
            if (candidate && this.profileApplyCount) dependencies.invalidateRendererProfile?.(this);
            const revision = (this.profileApplyRevision = (this.profileApplyRevision || 0) + 1);
            this.profileApplyCount = (this.profileApplyCount || 0) + 1;
            const labels = getLanguage();
            const { clashApi, profilesPath, coreRunRevision } = this;
            const requested = candidate && this.profiles?.files?.find((entry) => entry.time === candidate?.time);
            const headers = requested?.headers ?? "";
            const current = () =>
                !this.stopping &&
                revision === this.profileApplyRevision &&
                clashApi === this.clashApi &&
                profilesPath === this.profilesPath &&
                coreRunRevision === this.coreRunRevision;
            const apply = async () => {
                // Accepted settings edits must reach durable storage before Core sees them.
                try {
                    if (this.flushSettings) await this.flushSettings();
                } catch {
                    if (!current()) return { success: false, message: null, superseded: true };
                    const prior = this.profileActivation;
                    const sameSession =
                        prior && prior.directory === profilesPath && prior.coreRevision === coreRunRevision;
                    const pending = sameSession && prior.phase === "applying";
                    const message = pending
                        ? [labels.profileSettingsUnsaved(), labels.profileCoreUnknown()].join("\n")
                        : labels.profileSettingsUnsaved();
                    if (pending) {
                        // A previous PUT may already have reached Core, but this
                        // newer request will never enter the serialized apply.
                        dependencies.invalidateRendererProfile?.(this);
                        this.profileActivation = {
                            phase: "unknown",
                            directory: profilesPath,
                            coreRevision: coreRunRevision,
                            message
                        };
                    } else if (!sameSession) {
                        // Startup and resume have no foreground caller to display the reason.
                        this.profileActivation = {
                            phase: "failed",
                            directory: profilesPath,
                            coreRevision: coreRunRevision,
                            message
                        };
                    } else {
                        const warnings = [...(prior.warnings || [])];
                        const interrupted = new Set(prior.unsavedProxyGroups);
                        if (pendingProxySelectionTime && prior.runningTime === pendingProxySelectionTime) {
                            if (pendingProxyChoices?.size) {
                                for (const name of pendingProxyChoices.keys()) interrupted.add(name);
                            } else if (!warnings.includes(labels.profileProxyUnsaved()))
                                warnings.push(labels.profileProxyUnsaved());
                        }
                        this.profileActivation = {
                            ...prior,
                            ...(interrupted.size ? { unsavedProxyGroups: [...interrupted] } : {}),
                            message: prior.message?.includes(message)
                                ? prior.message
                                : [prior.message, message].filter(Boolean).join("\n"),
                            ...(warnings.length ? { warnings } : {})
                        };
                    }
                    return { success: false, coreState: pending ? "unknown" : "not-submitted", message };
                }
                if (!current()) return { success: false, message: null, superseded: true };
                const active = this.profileActivation;
                if (
                    disableStartupTun &&
                    (candidate ||
                        initializing ||
                        network ||
                        this.proxyOperation !== "tun" ||
                        this.proxyTarget !== false ||
                        this.isAppSuspend ||
                        this.clashStatus !== dependencies.connectionStatus.CONNECTED ||
                        active?.phase !== "unknown" ||
                        active.directory !== profilesPath ||
                        active.coreRevision !== coreRunRevision)
                )
                    return { success: false, coreState: "not-submitted", message: labels.profileCoreUnknown() };
                if (requested && candidate) {
                    const entry = this.profiles.files.find((file) => file.time === candidate?.time);
                    if (!entry || entry.url !== candidate.url || (entry.headers ?? "") !== headers) {
                        if (active?.phase === "applying")
                            this.profileActivation = {
                                phase: "unknown",
                                directory: profilesPath,
                                coreRevision: coreRunRevision,
                                message: labels.profileCoreUnknown()
                            };
                        return {
                            success: false,
                            coreState: "not-submitted",
                            message: labels.profileFileChanged(),
                            superseded: true
                        };
                    }
                }
                if (
                    !candidate &&
                    !initializing &&
                    active &&
                    active.directory === profilesPath &&
                    active.coreRevision === coreRunRevision
                ) {
                    // A reconnect or wake is not a request to return to the
                    // saved startup index when a different profile is running.
                    const target = profileRefreshTarget(active, profilesPath, coreRunRevision);
                    const time = target?.time;
                    const entry = time ? this.profiles.files.find((file) => file.time === time) : undefined;
                    if ((active.phase === "unknown" && !disableStartupTun) || (time && !entry)) {
                        const message = labels.profileCoreUnknown();
                        if (active.phase !== "unknown")
                            this.profileActivation = {
                                phase: "unknown",
                                directory: profilesPath,
                                coreRevision: coreRunRevision,
                                message
                            };
                        return { success: false, coreState: "not-submitted", message };
                    }
                    if (
                        entry?.time &&
                        (active.phase === "unconfirmed" ||
                            active.pendingRefresh === "unconfirmed" ||
                            this.profiles.files[this.profiles.index]?.time !== entry.time)
                    ) {
                        candidate = {
                            time: entry.time,
                            url: entry.url,
                            directory: profilesPath,
                            ...(target?.refreshOnly ? { refreshOnly: true } : {})
                        };
                    }
                }
                return refreshRendererProfile(this, {
                    candidate,
                    savedRetry:
                        !disableStartupTun && dependencies.profileFiles?.loadAsync
                            ? {
                                  load: dependencies.profileFiles.loadAsync,
                                  sleep: dependencies.sleep,
                                  verifyMixin: dependencies.verifySavedMixin,
                                  current: () => current() && !this.serviceOperation && !this.isCoreRestarting
                              }
                            : undefined,
                    wifiTun: initializing ? () => runtime(this).network.tunRule : undefined,
                    disableStartupTun: disableStartupTun
                        ? { load: dependencies.profileFiles.loadAsync, sleep: dependencies.sleep }
                        : undefined,
                    pendingProxySelectionTime,
                    pendingProxyChoices,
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
                    onUnconfirmedPut: (code) => reportUnconfirmed("put", code),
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
            };
            // Watchers reserve their result synchronously, before the first
            // settings await. A toggle must not consume a previous refresh.
            const pending = apply()
                .catch(() => {
                    if (!current()) return { success: false, message: null, superseded: true };
                    const message = labels.profileCoreUnknown();
                    this.profileActivation = {
                        phase: "unknown",
                        directory: profilesPath,
                        coreRevision: coreRunRevision,
                        message
                    };
                    return { success: false, coreState: "unknown", message };
                })
                .finally(() => {
                    this.profileApplyCount -= 1;
                });
            if (clashApi) trackProfileRefresh(clashApi, pending);
            return pending;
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
