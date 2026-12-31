// @ts-check
"use strict";
const { lanForProfile } = require("../../../shared/core/network/profile-lan-policy");

const { createProfileApplication, ProfileApplication } = require("./profile-application");
const { ProfileTarget } = require("./profile-target");
const { StartupTunAttempt } = require("./startup-tun");
const { confirmProxyChoices, savedProxyChoices, unsavedProxyGroups } = require("./proxy-group-preferences");
const { trackProfileRefresh } = require("../../../shared/core/network/profile-refresh-state");
const { resolveTapMode, allowsLegacyTap, isTapDns } = require("../../../shared/core/network/legacy-tap-policy");
const { createTranslator } = require("../../../shared/core/i18n/language");
const { configApplyTimeout } = require("../../../shared/core/network/config-apply-policy");

/** @param {import("./profile-application-types").Preferences} state */
function switches({ tun, mixin, tapMode, tapAllowMulticast }) {
    return { tun, mixin, tapMode, tapAllowMulticast };
}

// Each dashboard owns one write chain and its last accepted/completed policy.
// Invalidating preparation preserves that chain: a submitted controller write
// must finish before the replacement request or any compensation can write.
class ProfileRefreshSession {
    #view;
    #network;
    /** @type {import("./profile-application-types").Pending|undefined} */
    #pending;
    // Switches drive disconnect cleanup. Only a completed policy for the
    // same accepted target can supply a rollback or save-only retry.
    /** @type {import("./profile-application-types").Applied|undefined} */
    #appliedSwitches;
    /** @type {import("./profile-application-types").Accepted|{target:ProfileTarget}|undefined} */
    #acceptedPolicy;
    /** @type {import("./profile-application-types").Completed|undefined} */
    #completedPolicy;
    // Retire pending TAP setup even if neither the core nor the file changed.
    #invalidationRevision = 0;
    /** @type {AbortController|undefined} */
    #setupController;
    /** @param {import("./profile-application-types").RefreshView} view @param {import("./profile-application-types").ProfileNetworkActions} network */
    constructor(view, network) {
        this.#network = network;
        this.#view = view;
    }
    /** @param {()=>boolean} current */
    async #stopTap(current) {
        const vm = this.#view;
        const owned = vm.tun2socks;
        if (!current()) return false;
        // A successful native STOP returns null. Never clear a newer handle.
        const stopped = await vm.killSpawned(owned);
        if (stopped === false || vm.tun2socks !== owned) return false;
        // Supersession cannot revive an already stopped process. Retire only
        // this handle, while still refusing further work for an obsolete request.
        vm.tun2socks = null;
        return current();
    }
    invalidate() {
        this.#invalidationRevision++;
        if (this.#pending) {
            this.#pending.invalidated = true;
            this.#pending.controller.abort();
        }
        this.#setupController?.abort();
    }
    #retirePolicy() {
        this.#acceptedPolicy = undefined;
        this.#completedPolicy = undefined;
    }
    /** @param {string} time @param {import("./profile-application-types").RefreshDependencies["readProfileSource"]} read */
    async verifyProfileSource(time, read) {
        const target = await this.#matchingSource(time, read);
        return target ? target.digest() : false;
    }
    /** @param {import("./profile-application-types").RefreshDependencies["readProfileSource"]} read
     * @param {{current:()=>boolean, message:string}} review */
    async recheckRunningProfile(read, review) {
        const status = this.#view.profileActivation;
        if (!status?.runningTime || status.phase === "applying" || this.#view.stopping) return;
        // A page visit can invalidate a stale selection, never authorize a write.
        const target = await this.#matchingSource(status.runningTime, read, review);
        const vm = this.#view;
        if (!target || !status.unrestored?.length || !review.current() || vm.profileActivation !== status) return;
        try {
            const snapshot = await vm.clashApi.getProxies();
            const policy = this.#acceptedPolicy;
            if (
                review.current() &&
                !vm.stopping &&
                vm.profileActivation === status &&
                target.matches(vm) &&
                policy?.target === target
            )
                confirmProxyChoices(status, snapshot, undefined, "config" in policy ? policy.config : undefined);
        } catch {
            // An unavailable list cannot resolve a previous group failure.
        }
    }
    // A file notification can wait for the in-flight result. A network
    // change also affects preparation and DNS, so check its inputs now.
    /** @param {string} readFailure @param {boolean} network
     * @param {import("../../../shared/core/network/profile-refresh-state").ProfileCandidate["matchesDownload"]} [matchesDownload]
     * @param {()=>boolean} [pageCurrent]
     * @param {import("../../core/native/repository-client").ProfilesRepositoryClient["reviewProfile"]} [reviewFile]
     * @returns {Promise<"reload"|"verified"|"deferred"|"different">|undefined} */
    reviewPendingProfile(readFailure, network, matchesDownload, pageCurrent, reviewFile) {
        const vm = this.#view;
        const pending = this.#pending;
        if (!pending?.result || !pending.target.hasSource) return;
        const { target } = pending;
        const { profileApplyRevision } = vm;
        const current = () =>
            !vm.stopping &&
            (!pageCurrent || pageCurrent()) &&
            this.#pending === pending &&
            !pending.invalidated &&
            vm.profileApplyRevision === profileApplyRevision &&
            vm.profileActivation?.phase !== "unknown" &&
            target.matches(vm, true);
        const settled = pending.result;
        /** @returns {Promise<"changed"|"unreadable"|undefined>} */
        const compare = async () => {
            if (!current()) return;
            if (reviewFile) {
                // Only a stable read of this request's own source can establish
                // a baseline. A later save may deliberately keep the same text.
                const prior = pending.fileVersion;
                try {
                    const file = await reviewFile(target.directory, target.time, prior?.version);
                    if (!file || !current()) return;
                    if (file.unavailable !== undefined) {
                        // The failed attempt can suppress another read, never
                        // establish a saved version or replace a verified one.
                        pending.fileVersion = { version: file.unavailable, writeVersion: prior?.writeVersion };
                        return;
                    }
                    if (
                        !target.matchesText(file.source) ||
                        (prior?.writeVersion && file.writeVersion !== prior.writeVersion)
                    )
                        return "changed";
                    pending.fileVersion = { version: file.version, writeVersion: file.writeVersion };
                } catch {
                    // No usable identity. Recheck on a later event without
                    // authorizing a reload or discarding the last good read.
                }
                return;
            }
            try {
                const text = await pending.readProfileSource(target.directory, target.time);
                if (
                    current() &&
                    (!target.matchesText(text) || (network && pending.interfaceName !== vm.finalInterfaceName))
                )
                    return "changed";
            } catch {
                if (current()) return "unreadable";
            }
        };
        /** @param {"changed"|"unreadable"|undefined} decision
         * @returns {Promise<"reload"|"verified"|"deferred"|"different">} */
        const finish = async (decision) => {
            if (!current()) return "deferred";
            if (decision === "unreadable") {
                this.#retirePolicy();
                vm.profileActivation = {
                    phase: "unknown",
                    directory: target.directory,
                    coreRevision: vm.coreRunRevision,
                    warnings: vm.profileActivation?.warnings,
                    unrestored: vm.profileActivation?.unrestored,
                    message: readFailure
                };
                return "deferred";
            }
            if (decision === "changed") return "reload";
            // Only a matching download may claim an already completed apply.
            if (!matchesDownload || this.#completedPolicy?.target !== target) return "deferred";
            const digest = await target.digest();
            if (!current()) return "deferred";
            return matchesDownload(digest) ? "verified" : "different";
        };
        if (!network) {
            const check = (reviewFile && pending.fileReview ? pending.fileReview : settled).then(compare).then(finish);
            if (reviewFile) pending.fileReview = check;
            return check;
        }
        // Only the source read belongs to the write guard. Waiting for settled
        // inside it would make the original application wait for itself.
        const inspect = async () => {
            const change = await compare();
            if (change && current()) {
                pending.replacement = change;
                // A native TAP launch may be waiting for the cancellation
                // signal. Do not wait for its result before notifying it.
                pending.controller.abort();
            }
        };
        pending.comparison = pending.comparison ? pending.comparison.then(inspect) : inspect();
        return pending.comparison.then(() => settled).then(() => finish(pending.replacement));
    }
    // A mismatch revokes both policies and publishes unknown for this target.
    // A stale read also returns false, but cannot change the new owner.
    /** @param {string} time @param {import("./profile-application-types").RefreshDependencies["readProfileSource"]} read
     * @param {{current:()=>boolean, message:string}} [review] */
    async #matchingSource(time, read, review) {
        const vm = this.#view;
        const { profileActivation: status, profileApplyRevision } = vm;
        const target = this.#acceptedPolicy?.target;
        if (!target || !status || target.time !== time || status.runningTime !== time) return false;
        const valid = await target.unchanged(vm, read);
        // An old core's read can finish after restart but before its replacement
        // connects. Only the original session can mark its own source unknown.
        if (
            vm.stopping ||
            (review && !review.current()) ||
            !target.sameSession(vm) ||
            vm.profileApplyRevision !== profileApplyRevision ||
            vm.profileActivation !== status ||
            this.#acceptedPolicy?.target !== target
        )
            return false;
        if (!valid) {
            // A local edit invalidates the saved policy. It does not undo failed
            // side effects, but another subscription must not inherit them.
            const warnings = target.matches(vm) ? status.warnings : undefined;
            this.#retirePolicy();
            vm.profileActivation = {
                phase: "unknown",
                directory: status.directory,
                coreRevision: status.coreRevision,
                ...(review ? { message: review.message } : {}),
                ...(target.matches(vm) && status.unrestored?.length ? { unrestored: status.unrestored } : {}),
                ...(warnings?.length ? { warnings } : {})
            };
        }
        return valid ? target : false;
    }
    /** @param {import("./profile-application-types").RefreshDependencies} dependencies */
    refresh(dependencies) {
        const vm = this.#view;
        const predecessor = this.#pending;
        const recovery = dependencies.disableStartupTun;
        const priorStartup = predecessor?.invalidated ? undefined : predecessor?.startupTun;
        const startup = recovery ? priorStartup : undefined;
        const labels = dependencies.getLanguage?.() || createTranslator(1);
        if (
            recovery &&
            (!startup || dependencies.candidate || vm.profileActivation?.phase !== "unknown" || !startup.matches(vm))
        )
            return Promise.resolve({
                success: false,
                coreState: "not-submitted",
                message: labels.profileCoreUnknown()
            });
        this.invalidate();
        const { clashApi, profilesPath, coreRunRevision, profileApplyRevision } = vm;
        const { candidate, readProfileSource } = dependencies;
        // A wake and an interface change can race while reading the same
        // file. The transient applying card has no startup save result.
        const previousStatus =
            vm.profileActivation?.phase === "applying" ? predecessor?.priorSelection : vm.profileActivation;
        const startupUnconfirmed = () => vm.profileSelectionUnconfirmed ?? previousStatus?.phase === "unconfirmed";
        const target = new ProfileTarget(vm, candidate);
        const { profiles, time: profileTime } = target;
        const setup = this.#setupController;
        /** @type {import("./profile-application-types").Pending} */
        const request = {
            controller: new AbortController(),
            target,
            readProfileSource,
            interfaceName: vm.finalInterfaceName,
            invalidated: false
        };
        if (previousStatus?.phase === "unsaved" || previousStatus?.phase === "unconfirmed")
            request.priorSelection = previousStatus;
        // A replacement can enter before Vue observes an index edit. Reusing
        // the filename must not transfer the pending click to a different source.
        const replacedSource =
            predecessor &&
            vm.profileActivation?.phase === "applying" &&
            vm.profileActivation.directory === profilesPath &&
            vm.profileActivation.coreRevision === coreRunRevision &&
            vm.profileActivation.pendingTime === profileTime &&
            predecessor.target.time === profileTime &&
            !predecessor.target.matches(vm);
        const isCurrent = () =>
            this.#pending === request &&
            this.#setupController === setup &&
            !request.invalidated &&
            vm.profileApplyRevision === profileApplyRevision &&
            target.matches(vm, true) &&
            (!!candidate || vm.profiles.files[vm.profiles.index]?.time === profileTime);
        let unrestored =
            previousStatus?.directory === profilesPath && previousStatus.coreRevision === coreRunRevision
                ? previousStatus.unrestored
                : undefined;
        /** @type {(() => boolean)|undefined} */
        let wifiCorrection;
        let wifiChanged = false;
        const publish = (
            /** @type {Omit<import("../../../shared/core/network/profile-refresh-state").ProfileActivation,"directory"|"coreRevision">} */ status
        ) => {
            if (
                this.#pending === request &&
                vm.profilesPath === profilesPath &&
                vm.clashApi === clashApi &&
                vm.coreRunRevision === coreRunRevision &&
                vm.profileApplyRevision === profileApplyRevision
            ) {
                const interrupted = new Set();
                if (status.runningTime && !["applying", "applied"].includes(status.phase)) {
                    if (
                        previousStatus?.directory === profilesPath &&
                        previousStatus.coreRevision === coreRunRevision &&
                        previousStatus.runningTime === status.runningTime
                    )
                        for (const name of previousStatus.unsavedProxyGroups || []) interrupted.add(name);
                    if (status.runningTime === dependencies.pendingProxySelectionTime) {
                        const selected = vm.profiles.files.find((entry) => entry.time === status.runningTime)?.selected;
                        for (const name of unsavedProxyGroups(selected, dependencies.pendingProxyChoices))
                            interrupted.add(name);
                    }
                }
                vm.profileActivation = {
                    ...status,
                    directory: profilesPath,
                    coreRevision: coreRunRevision,
                    ...(interrupted.size ? { unsavedProxyGroups: [...interrupted] } : {}),
                    ...(wifiChanged && status.runningTime && this.#appliedSwitches?.tun !== vm.isTunEnable
                        ? { wifiTunPending: true }
                        : {}),
                    ...(status.phase !== "applying" && status.runningTime && unrestored?.length ? { unrestored } : {})
                };
            }
        };
        const save = async (/** @type {ProfileTarget} */ applied) => {
            if (!isCurrent() || !(await applied.unchanged(vm, readProfileSource)) || !isCurrent())
                return { success: false, coreState: "accepted", message: labels.profileFileChanged(), changed: true };
            const index = vm.profiles.files.findIndex((item) => item.time === profileTime);
            let saved = false,
                unsaved = false;
            try {
                saved =
                    index >= 0 &&
                    (await vm.changeProfileIndex({
                        index,
                        time: profileTime,
                        current: isCurrent,
                        sourceDigest: await applied.digest()
                    })) === true;
            } catch (error) {
                unsaved =
                    !!error &&
                    typeof error === "object" &&
                    "code" in error &&
                    error.code === "CFW_PROFILE_SELECTION_UNSAVED";
            }
            if (!(await applied.unchanged(vm, readProfileSource)))
                return { success: false, coreState: "accepted", message: labels.profileFileChanged(), changed: true };
            if (saved) return { success: true, coreState: "accepted", message: null };
            if (unsaved)
                return {
                    success: false,
                    coreState: "accepted",
                    unsaved: true,
                    message: labels.profileSelectionUnsaved()
                };
            return {
                success: false,
                coreState: "accepted",
                unconfirmed: true,
                message: labels.profileSelectionUnknown()
            };
        };
        // A Wi-Fi correction is part of this one startup. Keep the original
        // target for explicit shutdown if that correction enabled TUN and
        // lost its reply. Later refreshes cannot obtain this permission.
        const initialTun =
            vm.isInitializing && !candidate && !predecessor && !previousStatus && !this.#appliedSwitches
                ? new StartupTunAttempt(vm, target)
                : undefined;
        const run = async () => {
            if (!isCurrent()) return { success: false, coreState: "not-submitted", message: null, superseded: true };
            const { platform, setDns, messages } = dependencies;
            if (vm.profileActivation?.phase === "unknown") this.#retirePolicy();
            const previous = this.#appliedSwitches;
            const previousPolicy =
                this.#acceptedPolicy?.target === this.#completedPolicy?.target ? this.#completedPolicy : undefined;
            let observedTun = false;
            if (recovery && startup) {
                const denied = { success: false, coreState: "not-submitted", message: labels.profileCoreUnknown() };
                request.startupTun = startup;
                try {
                    const ready = await startup.ready(vm, recovery.sleep, isCurrent);
                    if (!ready || !isCurrent() || !startup.matches(vm)) return denied;
                    observedTun = ready === "active";
                } catch {
                    return { ...denied, retryStartupTun: isCurrent() && startup.matches(vm) };
                }
            }
            if (replacedSource)
                return {
                    success: false,
                    coreState: "not-submitted",
                    message: labels.profileFileChanged(),
                    changed: true
                };
            if (candidate?.refreshOnly && !this.#acceptedPolicy)
                return { success: false, coreState: "unknown", message: labels.profileCoreUnknown(), deferred: true };
            if (
                candidate?.refreshOnly &&
                (this.#acceptedPolicy?.target.time !== profileTime || !this.#acceptedPolicy?.target.matches(vm))
            )
                return {
                    success: false,
                    coreState: "not-submitted",
                    message: labels.profileFileChanged(),
                    changed: true
                };
            if (candidate?.saveOnly) {
                if (
                    vm.profileActivation?.phase !== "unsaved" ||
                    previousPolicy?.profileTime !== profileTime ||
                    !previousPolicy
                )
                    return {
                        success: false,
                        coreState: "not-submitted",
                        message: labels.profileFileChanged(),
                        changed: true
                    };
                const warnings = vm.profileActivation.warnings;
                return { ...(await save(previousPolicy.target)), warnings };
            }
            // A sender can be waiting for its download reply while a second
            // download or external editor has already replaced the file.
            // Validate the actual input before running parsers or Mixin.
            /** @type {string | undefined} */
            let checkedSource;
            if (startup) {
                try {
                    checkedSource = await target.read(readProfileSource);
                } catch {
                    // An unreadable file cannot be used in place of the startup input.
                }
                if (!isCurrent() || !startup.matches(vm) || !startup.target.sameSource(target))
                    return {
                        success: false,
                        coreState: "not-submitted",
                        message: labels.profileFileChanged(),
                        changed: true
                    };
            }
            if (candidate?.matchesDownload) {
                let matches = false;
                try {
                    checkedSource = await target.read(readProfileSource);
                    matches = candidate.matchesDownload(await target.digest());
                } catch {
                    // An unreadable file is not evidence that the right body arrived.
                }
                if (!isCurrent())
                    return { success: false, coreState: "not-submitted", message: null, superseded: true };
                if (!matches) {
                    const active = vm.profileActivation;
                    const changed =
                        active?.phase === "applying" ||
                        (active?.runningTime === profileTime && !previousPolicy?.target.sameSource(target));
                    return {
                        success: false,
                        coreState: "not-submitted",
                        message: labels.profileFileChanged(),
                        deferred: true,
                        differentDownload: true,
                        ...(changed ? { changed: true } : {})
                    };
                }
            }
            publish({
                phase: "applying",
                pendingTime: profileTime,
                // A download replacing this refresh must not turn it into an explicit selection.
                pendingRefresh:
                    candidate && !candidate.refreshOnly ? undefined : startupUnconfirmed() ? "unconfirmed" : "running",
                runningTime:
                    previousPolicy?.target.matches(vm) && this.#acceptedPolicy?.target === previousPolicy.target
                        ? previousPolicy.profileTime
                        : undefined
            });
            const previousMenu = [...(vm.menuItems || [])];
            // Manual choices made after the last apply supersede the mode and
            // saved selections captured when that apply originally completed.
            const previousMode = vm.mode || previousPolicy?.mode;
            const previousEntry = () => vm.profiles.files.find((entry) => entry.time === previousPolicy?.profileTime);
            const savedMode = previousEntry()?.mode;
            const groups = previousEntry()?.selected;
            const previousGroups = Array.isArray(groups)
                ? groups.map((item) => (item && typeof item === "object" ? { ...item } : item))
                : undefined;
            const sameGroups = () => JSON.stringify(previousGroups) === JSON.stringify(previousEntry()?.selected);
            const sameMode = () => savedMode === previousEntry()?.mode;
            const state = {
                tun: !recovery && vm.isTunEnable === true,
                mixin: vm.isMixinEnable === true,
                tapMode: resolveTapMode(vm.settings),
                tapAllowMulticast: vm.settings.tapAllowMulticast === true
            };
            const turnedOff =
                !!previous &&
                ((previous.tun && !state.tun) ||
                    (previous.mixin && !state.mixin) ||
                    previous.tapMode !== state.tapMode ||
                    previous.tapAllowMulticast !== state.tapAllowMulticast);
            let cleanupFailed = false;
            const onCleanupError = () => {
                cleanupFailed = true;
                dependencies.onDisconnectCleanupError?.();
            };
            let confirmedOff = false;
            const cleanup = await this.#network.prepareDisconnectCleanup({
                api: vm.clashApi,
                settings: vm.settings,
                disconnecting: observedTun || (turnedOff && previous.tunnelActive),
                // A lost startup acknowledgement gives us no prior policy for
                // other inbounds. Verify this TUN transition in the same session.
                scope: observedTun ? "tun" : "tunnel",
                verifyTunOff: async () => confirmedOff && isCurrent() && !!startup?.matches(vm),
                // Legacy TAP enters the core through SOCKS. Its metadata cannot be
                // distinguished from macOS System Proxy or manually configured SOCKS.
                includeSocks: previous?.tapActive && vm.isSystemProxyOn !== true,
                onError: onCleanupError
            });
            if (!isCurrent()) return { success: false, coreState: "not-submitted", message: null, superseded: true };
            const initialRule = !wifiCorrection && initialTun && dependencies.wifiTun?.();
            const connection = vm.clashStatus;
            if (wifiCorrection && !wifiCorrection())
                return { success: false, coreState: "not-submitted", message: labels.profileWifiTunPending() };
            const verifyRecovery = async () => {
                if (!startup || !recovery) return false;
                try {
                    const list = await recovery.load(profilesPath);
                    return (
                        startup.target.matchesStartup(list) &&
                        (await target.unchanged(vm, readProfileSource)) &&
                        startup.matches(vm)
                    );
                } catch {
                    return false;
                }
            };
            const accepted = /** @type {{payload?:import("./profile-application-types").Accepted["config"]}} */ ({});
            const networkEffects = dependencies.profileNetworkEffects;
            const currentInput = () => !request.replacement && isCurrent();
            // Only a stable startup selection can stand in for the user's
            // Apply saved profile action. Never replace a different running file.
            const retry =
                !recovery &&
                !wifiCorrection &&
                !startupUnconfirmed() &&
                !request.priorSelection &&
                (!previousStatus?.runningTime || previousStatus.runningTime === profileTime) &&
                target.matchesStartup(vm.profiles)
                    ? dependencies.savedRetry
                    : undefined;
            const waitForReview = async () => {
                const checked = !!request.comparison;
                while (request.comparison) {
                    const check = request.comparison;
                    await check;
                    if (request.comparison === check) request.comparison = undefined;
                }
                return checked;
            };
            const apply = createProfileApplication({
                ...dependencies,
                retry: retry
                    ? target.savedRetry(
                          vm,
                          {
                              ...retry,
                              current: () =>
                                  currentInput() &&
                                  retry.current() &&
                                  !request.startupTun &&
                                  request.interfaceName === vm.finalInterfaceName
                          },
                          readProfileSource
                      )
                    : undefined,
                clashApi: vm.clashApi,
                readProfileSource: async (folder, name) =>
                    checkedSource ??
                    (wifiCorrection ? readProfileSource(folder, name) : target.read(readProfileSource)),
                wifiRuleCurrent: wifiCorrection,
                verifySource: recovery
                    ? verifyRecovery
                    : wifiCorrection
                      ? async (source) => target.matchesText(source) && (await target.unchanged(vm, readProfileSource))
                      : candidate
                        ? () => target.unchanged(vm, readProfileSource)
                        : undefined,
                onUnconfirmedPut: (code, requestedTun) => {
                    if (state.tun && requestedTun && initialTun?.matches(vm) && (!wifiCorrection || wifiCorrection()))
                        request.startupTun = initialTun;
                    dependencies.onUnconfirmedPut?.(code, requestedTun);
                },
                waitForReview,
                onUnrestored: (choices) => {
                    unrestored = choices;
                },
                effects: {
                    hasTap: () => networkEffects.hasTap(),
                    renewDhcp: () => networkEffects.renewDhcp(),

                    async detectInterface() {
                        vm.isDetectingProfileInterface = true;
                        try {
                            await vm.detectInterfaceName();
                            await vm.$nextTick?.();
                            request.interfaceName = vm.finalInterfaceName;
                            return request.interfaceName;
                        } finally {
                            vm.isDetectingProfileInterface = false;
                        }
                    },
                    setPayload: (
                        /** @type {import("./profile-application-types").Accepted["config"]} */ config,
                        /** @type {{submitted:string,tapAuthorized:boolean}} */ policy
                    ) => {
                        accepted.payload = config;
                        unrestored = undefined;
                        this.#acceptedPolicy = {
                            config,
                            submitted: policy?.submitted,
                            tapAuthorized: policy?.tapAuthorized === true,
                            profileTime,
                            target,
                            readProfileSource,
                            ...state
                        };
                        vm.setCurrentProfilePayload({ payload: config });
                    },
                    /** @param {boolean} visible */
                    setProvidersVisible(visible) {
                        const items = vm.menuItems;
                        if (visible && !items.some((item) => item.path === "/home/provider")) {
                            vm.setMenuItems({ items: [...items, { path: "/home/provider" }] });
                        } else if (!visible)
                            vm.setMenuItems({ items: items.filter((item) => item.path !== "/home/provider") });
                    },
                    setDns: (/** @type {string[]} */ addresses) => setDns(addresses, currentInput, waitForReview),
                    /** @param {boolean} changed */
                    setDnsChanged(changed) {
                        vm.isUserDNSChanged = changed;
                    },
                    resetDns() {
                        return vm.resetDNS();
                    },
                    /** @param {string} mode */
                    switchMode(mode) {
                        return vm.switchMode(mode, false);
                    },
                    /** @param {{isCurrent:()=>boolean,signal?:AbortSignal}} options */
                    async startTap(options) {
                        const previousTap = vm.tun2socks;
                        const started = await vm.spawnTun2socks({
                            ...options,
                            allowMulticast: state.tapAllowMulticast
                        });
                        // A replacement belongs to another operation. Do not compensate by stopping it.
                        if (started === false && vm.tun2socks && vm.tun2socks !== previousTap)
                            request.invalidated = true;
                        return started;
                    },
                    stopTap: () => this.#stopTap(isCurrent)
                }
            });
            /** @type {import("./profile-application-types").ApplyResult} */
            const result = await apply({
                profiles,
                profilesPath,
                confData: vm.confData,
                settings: vm.settings,
                tunConfig: state.tun
                    ? this.#network.buildTunConfig(vm.tunSettings, platform, vm.settings.proxyCore)
                    : null,
                mixinEnabled: state.mixin,
                requireTunOff: !!recovery || (!!wifiCorrection && !state.tun),
                isCurrent: currentInput,
                signal: request.controller.signal
            });
            if (result.coreState === "accepted") request.startupTun = undefined;
            if (request.replacement && isCurrent()) {
                // Missing acknowledgement takes precedence over a fresher
                // input. No automatic event can authorize a second PUT.
                if (result.coreState === "unknown") {
                    this.#retirePolicy();
                    return { success: false, coreState: "unknown", message: labels.profileCoreUnknown() };
                }
                if (result.coreState === "accepted") {
                    // Core accepted this body, but its network effects did not
                    // finish. Keep the identity without authorizing TAP or rollback.
                    this.#acceptedPolicy = { target };
                    this.#completedPolicy = undefined;
                }
                return { ...result, success: false, superseded: true };
            }
            if (result.coreState === "unknown" || (result.superseded && result.coreState === "accepted")) {
                // A late or unconfirmed write may have displaced the old policy.
                this.#retirePolicy();
            }
            if (result.success) {
                const tunnelActive = !!(accepted.payload?.tun?.enable || vm.tun2socks);
                this.#appliedSwitches = { ...state, tunnelActive, tapActive: !!vm.tun2socks };
                if (this.#acceptedPolicy && "config" in this.#acceptedPolicy)
                    this.#completedPolicy = { ...this.#acceptedPolicy, mode: vm.mode, tapActive: !!vm.tun2socks };
                if (startup && isCurrent()) {
                    // A 204 confirms the preference. Use the same fresh reading
                    // for the explicit action's feedback and targeted cleanup.
                    const report = startup.matches(vm) && (await startup.readState(vm, 1000).catch(() => false));
                    if (!report || !startup.matches(vm)) result.message = labels.profileTunUnverified();
                    else if (report === "active") result.message = labels.networkTunStillActive();
                    else confirmedOff = report === "inactive";
                }
                await cleanup(!tunnelActive);
                if (cleanupFailed) result.warnings = [...(result.warnings || []), labels.profileCleanupWarning()];
                // A download can replace the startup file while its PUT is
                // outstanding. The acknowledgement covers only the old body.
                if (vm.isInitializing && profileTime && isCurrent() && !(await target.unchanged(vm, readProfileSource)))
                    return { ...result, success: false, changed: true, message: labels.profileFileChanged() };
                const latestRule = !wifiCorrection && initialTun && dependencies.wifiTun?.();
                if (
                    initialTun &&
                    latestRule &&
                    latestRule !== initialRule &&
                    latestRule.enabled === vm.isTunEnable &&
                    latestRule.enabled !== state.tun
                ) {
                    wifiChanged = true;
                    wifiCorrection = () =>
                        isCurrent() &&
                        !!vm.isInitializing &&
                        initialTun.sameInputs(vm) &&
                        vm.clashStatus === connection &&
                        dependencies.wifiTun?.() === latestRule &&
                        latestRule.enabled === vm.isTunEnable;
                    if (wifiCorrection()) return result;
                }
                if (isCurrent()) dependencies.onProfileApplied?.();
                if (candidate && !candidate.refreshOnly && isCurrent()) {
                    const persisted = await save(target);
                    if (!persisted.success) return { ...result, ...persisted, coreApplied: true };
                }
            } else if (result.tapFailed && isCurrent()) {
                const incomplete = (/** @type {string} */ reason) => ({
                    ...result,
                    rolledBack: false,
                    actualState: state,
                    message: `${result.message}\n\n${labels.tapRollbackFailed({ reason })}`
                });
                const unknown = () => ({
                    ...result,
                    coreState: "unknown",
                    coreApplied: false,
                    rolledBack: false,
                    message: `${result.message}\n\n${labels.profileCoreUnknown()}`
                });
                // Never send the previous payload across a change of Core,
                // directory or source. A failed STOP also blocks compensation.
                if (!(await this.#stopTap(isCurrent).catch(() => false)))
                    return incomplete(labels.profileTapStopFailed());
                if (!previousPolicy?.submitted) return incomplete(labels.tapNoPreviousConfiguration());
                const confirmedSource = async () =>
                    isCurrent() && (await previousPolicy.target.unchanged(vm, readProfileSource)) && isCurrent();
                if (!(await confirmedSource())) return incomplete(labels.profileFileChanged());
                const failedCleanup =
                    typeof clashApi.isReady === "function"
                        ? await this.#network.prepareDisconnectCleanup({
                              api: clashApi,
                              settings: vm.settings,
                              disconnecting: true,
                              scope: "tunnel",
                              includeSocks: vm.isSystemProxyOn !== true,
                              onError: onCleanupError
                          })
                        : async () => {
                              /* Without a ready controller no connection snapshot exists to clean up. */
                          };
                if (!(await confirmedSource())) return incomplete(labels.profileFileChanged());
                const hasProviders = ["proxy-providers", "rule-providers"].some(
                    (key) => Object.keys(previousPolicy.config[key] || {}).length > 0
                );
                let status;
                let lanUnconfirmed = false;
                try {
                    const rollback = await clashApi.putConfig(
                        {
                            payload: previousPolicy.submitted,
                            ...lanForProfile(previousPolicy.config, vm.settings.proxyCore)
                        },
                        { validateStatus: () => true, timeout: configApplyTimeout({ hasProviders }) }
                    );
                    status = rollback?.status;
                    lanUnconfirmed = rollback?.data?.lanUnconfirmed === true;
                } catch {
                    return unknown();
                }
                if (!isCurrent() || !Number.isInteger(status) || status < 100 || status > 599) return unknown();
                if (status !== 204) return incomplete(labels.profileSwitchStatus({ status }));
                if (!(await confirmedSource())) return unknown();
                // The old payload is now accepted. Its mode and TAP readiness
                // still need independent acknowledgements.
                this.#acceptedPolicy = previousPolicy;
                this.#completedPolicy = undefined;
                unrestored = undefined;
                // The rejected profile's field and provider warnings no longer
                // describe the restored configuration.
                const warnings =
                    previousStatus?.directory === profilesPath &&
                    previousStatus.coreRevision === coreRunRevision &&
                    previousStatus.runningTime === previousPolicy.profileTime
                        ? [...(previousStatus.warnings || [])]
                        : [];
                const failures = [];
                if (lanUnconfirmed) failures.push(labels.profileLanFailed());
                const restoring = () => isCurrent() && previousPolicy.target.matches(vm);
                try {
                    vm.setCurrentProfilePayload({ payload: previousPolicy.config });
                    vm.setMenuItems({ items: previousMenu });
                } catch {
                    failures.push(labels.profileEffectsFailed());
                }
                if (!restoring()) return unknown();
                if (Array.isArray(previousGroups) && sameGroups())
                    await ProfileApplication.restoreGroups(
                        clashApi,
                        previousGroups,
                        previousPolicy.config,
                        () => restoring() && sameGroups(),
                        (choices) => {
                            unrestored = choices;
                        },
                        vm.settings.proxyCore
                    );
                if (!restoring()) return unknown();
                if (previousMode) {
                    try {
                        if (!sameMode() || (await vm.switchMode(previousMode, false)) !== true)
                            failures.push(labels.profileModeFailed());
                    } catch {
                        failures.push(labels.profileModeFailed());
                    }
                }
                if (!restoring()) return unknown();
                await failedCleanup(true);
                if (cleanupFailed) warnings.push(labels.profileCleanupWarning());
                if (!restoring()) return unknown();
                if (previousPolicy.tapActive) {
                    // TAP runs on Windows only, and must never run beside TUN.
                    const installed = await Promise.resolve()
                        .then(() => networkEffects.hasTap())
                        .catch(() => null);
                    if (!(await confirmedSource())) return unknown();
                    if (installed !== true || previousPolicy.config.tun?.enable) {
                        failures.push(labels.profileTapRestoreFailed());
                        if (installed === null) failures.push(labels.tapStatusUnknown());
                    } else {
                        try {
                            const started = await vm.spawnTun2socks({
                                isCurrent: restoring,
                                signal: request.controller.signal,
                                allowMulticast: previousPolicy.tapAllowMulticast === true
                            });
                            if (started === false || started === null || !vm.tun2socks)
                                failures.push(labels.profileTapRestoreFailed());
                        } catch {
                            failures.push(labels.profileTapRestoreFailed());
                        }
                    }
                }
                if (!(await confirmedSource())) return unknown();
                if (!sameMode() && !failures.includes(labels.profileModeFailed()))
                    failures.push(labels.profileModeFailed());
                // A delayed save can publish during rollback. Verify those
                // choices against Core separately from the save outcome.
                if (!sameGroups()) unrestored = savedProxyChoices(previousEntry()?.selected);
                if (
                    dependencies.pendingProxySelectionTime &&
                    dependencies.pendingProxySelectionTime === previousPolicy.profileTime
                ) {
                    // A 204 can already be visible on the Proxies page while
                    // its readback is retired. The restored choice may differ.
                    if (!dependencies.pendingProxyChoices?.size) warnings.push(labels.profileProxyUnsaved());
                    dependencies.onProfileApplied?.();
                }
                this.#appliedSwitches = {
                    ...switches(previousPolicy),
                    tapActive: !!vm.tun2socks,
                    tunnelActive: !!(previousPolicy.config.tun?.enable || vm.tun2socks)
                };
                const rolledBack = failures.length === 0;
                if (rolledBack) this.#completedPolicy = previousPolicy;
                return {
                    ...result,
                    rolledBack,
                    actualState: switches(previousPolicy),
                    acceptedProfileTime: previousPolicy.profileTime,
                    ...(rolledBack ? { restoredProfileTime: previousPolicy.profileTime } : {}),
                    warnings: warnings.length ? warnings : undefined,
                    message: [result.message, labels.profilePreviousAccepted(), ...failures].join("\n")
                };
            } else if (result.coreState === "accepted" && !result.superseded) {
                // A failed secondary operation does not undo the accepted switches.
                return { ...result, actualState: state };
            }
            return result;
        };
        const attempt = () =>
            // Only a confirmed first submit may follow a Wi-Fi rule that
            // changed while it ran. The second pass never starts a third.
            run()
                .then((first) => (first.success && wifiCorrection?.() ? run() : first))
                .catch(() => ({
                    success: false,
                    coreState: "unknown",
                    message: labels.profileCoreUnknown()
                }));
        const result = (predecessor?.result || Promise.resolve()).then(attempt, attempt).then(async (outcome) => {
            // Preserve the pending target for a confirmed replacement, including
            // a running profile that differs from the next-startup selection.
            if (request.replacement && isCurrent() && outcome.coreState !== "unknown") return outcome;
            if (!isCurrent() || ("superseded" in outcome && outcome.superseded)) {
                if (outcome.coreState === "accepted" || outcome.coreState === "unknown") this.#retirePolicy();
                publish({ phase: "unknown", message: labels.profileCoreUnknown() });
                return { ...outcome, success: false, superseded: true };
            }
            const message = outcome.message;
            const warnings = "warnings" in outcome ? outcome.warnings : undefined;
            if ("differentDownload" in outcome && !("changed" in outcome)) return outcome;
            const pendingStartup = startupUnconfirmed();
            if (
                outcome.success &&
                candidate?.refreshOnly &&
                (pendingStartup || vm.profiles.files[vm.profiles.index]?.time !== profileTime)
            )
                publish({
                    phase: pendingStartup ? "unconfirmed" : "unsaved",
                    runningTime: profileTime,
                    message: pendingStartup ? labels.profileSelectionUnknown() : labels.profileSelectionUnsaved(),
                    warnings
                });
            else if (outcome.success) publish({ phase: "applied", runningTime: profileTime, warnings });
            else if (
                outcome.coreState === "unknown" ||
                "changed" in outcome ||
                (recovery && outcome.coreState !== "accepted")
            ) {
                this.#retirePolicy();
                const mayRetry =
                    !!request.startupTun &&
                    (outcome.coreState === "unknown" || ("retryStartupTun" in outcome && outcome.retryStartupTun));
                publish({
                    phase: "unknown",
                    message: mayRetry ? undefined : message,
                    ...(mayRetry ? { startupTunUnconfirmed: true } : {})
                });
                if (recovery && mayRetry) return { ...outcome, retryStartupTun: true };
            } else if (
                previousStatus?.phase === "unknown" &&
                previousStatus.directory === profilesPath &&
                previousStatus.coreRevision === coreRunRevision &&
                (outcome.coreState === "not-submitted" || outcome.coreState === "rejected")
            ) {
                // Refusing a different choice did not resolve the earlier PUT.
                // Keep automatic refresh blocked. A new lost reply must never
                // inherit the old startup request's explicit shutdown option.
                if (previousStatus.startupTunUnconfirmed && priorStartup?.matches(vm))
                    request.startupTun = priorStartup;
                publish({
                    phase: "unknown",
                    message: previousStatus.message,
                    selectionError: message,
                    warnings: previousStatus.warnings,
                    ...(request.startupTun ? { startupTunUnconfirmed: true } : {})
                });
            } else if ("unsaved" in outcome || "unconfirmed" in outcome) {
                publish({
                    phase: "unsaved" in outcome && outcome.unsaved ? "unsaved" : "unconfirmed",
                    runningTime: profileTime,
                    message,
                    warnings
                });
            } else if (outcome.coreState === "accepted" && !("rolledBack" in outcome && outcome.rolledBack)) {
                publish({
                    phase: "partial",
                    runningTime:
                        "acceptedProfileTime" in outcome && typeof outcome.acceptedProfileTime === "string"
                            ? outcome.acceptedProfileTime
                            : profileTime,
                    message,
                    warnings
                });
            } else {
                const interrupted = this.#acceptedPolicy;
                if (interrupted && !("config" in interrupted)) {
                    // A rejected replacement did not displace the last 204.
                    // Never infer the running profile from the startup index.
                    const valid = await interrupted.target.unchanged(vm, readProfileSource);
                    if (!isCurrent() || this.#acceptedPolicy !== interrupted) return outcome;
                    if (!valid) {
                        this.#retirePolicy();
                        publish({ phase: "unknown", message: labels.profileFileChanged() });
                    } else
                        publish({
                            phase: "partial",
                            runningTime: interrupted.target.time,
                            message: [message, labels.profileEffectsFailed()].filter(Boolean).join("\n"),
                            warnings
                        });
                    return outcome;
                }
                const prior = this.#completedPolicy;
                const valid =
                    prior &&
                    this.#acceptedPolicy?.target === prior.target &&
                    (!candidate && prior.profileTime === profileTime
                        ? prior.target.matches(vm) && prior.target.sameSource(target)
                        : await prior.target.unchanged(vm, readProfileSource));
                // Rejecting another file cannot confirm the startup write for
                // the profile that is still running. Keep its own retry and
                // warnings only while the original body is still verifiable.
                const uncertain = startupUnconfirmed();
                if (
                    isCurrent() &&
                    valid &&
                    previousStatus?.directory === profilesPath &&
                    previousStatus.coreRevision === coreRunRevision &&
                    previousStatus.runningTime === prior.profileTime &&
                    (previousStatus.phase === "unsaved" || previousStatus.phase === "unconfirmed") &&
                    (uncertain || vm.profiles.files[vm.profiles.index]?.time !== prior.profileTime)
                ) {
                    const selection = uncertain ? labels.profileSelectionUnknown() : labels.profileSelectionUnsaved();
                    publish({
                        phase: uncertain ? "unconfirmed" : "unsaved",
                        runningTime: prior.profileTime,
                        selectionError: message,
                        message: [message, selection].filter(Boolean).join("\n"),
                        warnings: [...new Set([...(previousStatus.warnings || []), ...(warnings || [])])]
                    });
                    return outcome;
                }
                if (
                    isCurrent() &&
                    valid &&
                    prior.profileTime &&
                    dependencies.pendingProxySelectionTime === prior.profileTime &&
                    !dependencies.pendingProxyChoices?.size &&
                    !warnings?.includes(labels.profileProxyUnsaved())
                ) {
                    // A rejected PUT leaves the previous profile running, but
                    // the interrupted proxy choice has not been confirmed on disk.
                    const pending = [...(warnings || []), labels.profileProxyUnsaved()];
                    publish({ phase: "failed", runningTime: prior.profileTime, message, warnings: pending });
                    return { ...outcome, warnings: pending };
                }
                if (isCurrent())
                    publish({ phase: "failed", runningTime: valid ? prior.profileTime : undefined, message, warnings });
            }
            return outcome;
        });
        request.result = result;
        this.#pending = request;
        trackProfileRefresh(clashApi, result);
        return result;
    }

    /** @param {import("./profile-application-types").TapSetup} dependencies @param {boolean} [installed] */
    async refreshTapAfterSetup(
        { hasTap, connectedStatus, current: pageCurrent = () => true, getLanguage = () => createTranslator(1), rebind },
        installed
    ) {
        const vm = this.#view;
        const { clashApi, coreRunRevision, profilesPath, profileApplyRevision } = vm;
        if (vm.stopping || !pageCurrent()) return { success: false, superseded: true };
        const existing = rebind ? vm.tun2socks : null;
        if (rebind && !existing) return { success: true };
        if (vm.profileActivation?.phase === "unknown") this.#retirePolicy();
        this.#setupController?.abort();
        const controller = new AbortController();
        this.#setupController = controller;
        const revision = this.#invalidationRevision;
        const current = () =>
            revision === this.#invalidationRevision &&
            !controller.signal.aborted &&
            !vm.stopping &&
            pageCurrent() &&
            vm.clashApi === clashApi &&
            vm.profilesPath === profilesPath &&
            vm.coreRunRevision === coreRunRevision &&
            vm.profileApplyRevision === profileApplyRevision;
        // Neither a driver change nor a port switch needs a full profile apply.
        // Reuse only the policy that the current Core already accepted.
        // A cancelled setup can leave an existing TAP alive. An inconclusive
        // enumeration is not permission to tear that working process down.
        if (!rebind && installed === undefined && vm.tun2socks) {
            const observed = await hasTap();
            if (!current()) return { success: false, superseded: true };
            if (observed !== true && observed !== false)
                return { success: false, message: getLanguage().tapStatusUnknown() };
            // The setup did not confirm stopping this handle. Enumeration is
            // evidence about the driver only and cannot authorize another stop.
            return { success: false, message: getLanguage().profileTapStopFailed() };
        }
        const previous = this.#appliedSwitches;
        const policy = this.#acceptedPolicy && "config" in this.#acceptedPolicy ? this.#acceptedPolicy : undefined;
        const syncTapState = () => {
            if (previous)
                this.#appliedSwitches = {
                    ...previous,
                    tapActive: !!vm.tun2socks,
                    tunnelActive: !!(vm.currentProfilePayload?.tun?.enable || vm.tun2socks)
                };
            const completedPolicy = this.#completedPolicy;
            if (completedPolicy && completedPolicy.config === policy?.config) {
                this.#completedPolicy = { ...completedPolicy, tapActive: !!vm.tun2socks };
            }
        };
        /** @param {()=>boolean} authorized */
        const stop = async (authorized) => {
            const stopped = await this.#stopTap(authorized).catch(() => false);
            if (!authorized()) return { success: false, superseded: true };
            if (!stopped) return { success: false, message: getLanguage().profileTapStopFailed() };
            syncTapState();
        };
        // Setup may already have removed the adapter. A port change must
        // keep its existing handle until the original policy is revalidated.
        if (!rebind) {
            const failure = await stop(current);
            if (failure) return failure;
            if (!current()) return { success: false, superseded: true };
        }
        if (!policy && (installed === undefined || (installed && vm.profileActivation?.phase === "unknown")))
            return { success: false, message: getLanguage().profileCoreUnknown() };
        if (installed === false || !policy || vm.clashStatus !== connectedStatus) return { success: !rebind };
        const samePolicy = () =>
            policy.tun === (vm.isTunEnable === true) &&
            policy.mixin === (vm.isMixinEnable === true) &&
            policy.tapMode === resolveTapMode(vm.settings) &&
            policy.tapAllowMulticast === (vm.settings.tapAllowMulticast === true);
        if (!samePolicy())
            return { success: false, message: "TAP policy changed; apply the current profile before starting TAP." };
        const eligible =
            allowsLegacyTap(vm.settings, policy.tapAuthorized) &&
            !policy.config.tun?.enable &&
            isTapDns(policy.config.dns);
        if (!eligible) return { success: !rebind };
        if (!rebind && installed === undefined) {
            const actual = await hasTap();
            if (!current()) return { success: false, superseded: true };
            if (actual === false) return { success: true };
            if (actual !== true) return { success: false, message: getLanguage().tapStatusUnknown() };
        }
        if (!policy.config["interface-name"] && !policy.config.tun?.["auto-detect-interface"]) {
            return {
                success: false,
                message:
                    "TAP is installed, but no upstream interface was available when the core configuration was applied. Connect to a network and apply the profile again."
            };
        }
        const active = () =>
            current() &&
            samePolicy() &&
            this.#acceptedPolicy === policy &&
            vm.profileActivation?.phase !== "unknown" &&
            !vm.isCoreRestarting &&
            vm.clashStatus === connectedStatus;
        if (!active()) return { success: false, superseded: true };
        // Verify the original file locally. Do not parse it again, rerun user
        // scripts or download Providers to restart a previously approved TAP.
        const sameSource = await policy.target.unchanged(vm, policy.readProfileSource);
        if (!active() || (vm.tun2socks ?? null) !== existing) return { success: false, superseded: true };
        if (!sameSource) {
            this.#retirePolicy();
            const message = getLanguage().profileFileChanged();
            vm.profileActivation = {
                phase: "unknown",
                directory: profilesPath,
                coreRevision: coreRunRevision,
                warnings: vm.profileActivation?.warnings,
                message
            };
            return { success: false, message };
        }
        if (rebind) {
            const failure = await stop(active);
            if (failure) return failure;
            if (!active() || vm.tun2socks) return { success: false, superseded: true };
        }
        const started = await vm.spawnTun2socks({
            isCurrent: active,
            signal: controller.signal,
            allowMulticast: policy.tapAllowMulticast === true
        });
        if (!active()) return { success: false, superseded: true };
        if (started === false || started === null)
            return { success: false, message: getLanguage().profileTapStartFailed() };
        syncTapState();
        return { success: true };
    }
}

/** @param {import("./profile-application-types").ProfileNetworkActions} network */
function createProfileSessions(network) {
    /** @type {WeakMap<import("./profile-application-types").RefreshView,ProfileRefreshSession>} */
    const sessions = new WeakMap();
    /** @param {import("./profile-application-types").RefreshView} view */
    function forView(view) {
        let session = sessions.get(view);
        if (!session) {
            session = new ProfileRefreshSession(view, network);
            sessions.set(view, session);
        }
        return session;
    }

    /** @param {import("./profile-application-types").RefreshView} view @param {import("./profile-application-types").RefreshDependencies} dependencies */
    function refreshProfile(view, dependencies) {
        return forView(view).refresh(dependencies);
    }
    /** @param {import("./profile-application-types").RefreshView} view */
    function invalidateProfileRefresh(view) {
        sessions.get(view)?.invalidate();
    }
    /** @param {import("./profile-application-types").RefreshView} view @param {Parameters<ProfileRefreshSession["reviewPendingProfile"]>} args */
    function reviewPendingProfile(view, ...args) {
        return sessions.get(view)?.reviewPendingProfile(...args);
    }
    /** @param {import("./profile-application-types").RefreshView} view @param {Parameters<ProfileRefreshSession["verifyProfileSource"]>} args */
    function verifyProfileSource(view, ...args) {
        return forView(view).verifyProfileSource(...args);
    }
    /** @param {import("./profile-application-types").RefreshView} view @param {Parameters<ProfileRefreshSession["recheckRunningProfile"]>} args */
    function recheckRunningProfile(view, ...args) {
        return forView(view).recheckRunningProfile(...args);
    }
    /** @param {import("./profile-application-types").RefreshView} view @param {import("./profile-application-types").TapSetup} dependencies @param {boolean} [installed] */
    function refreshTapAfterSetup(view, dependencies, installed) {
        return forView(view).refreshTapAfterSetup(dependencies, installed);
    }

    return {
        refreshProfile,
        invalidateProfileRefresh,
        reviewPendingProfile,
        verifyProfileSource,
        recheckRunningProfile,
        refreshTapAfterSetup
    };
}

module.exports = { ProfileRefreshSession, createProfileSessions };
