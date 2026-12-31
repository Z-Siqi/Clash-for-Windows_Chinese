// @ts-check
"use strict";

const { ProfilePreparation } = require("./prepare-profile");
const { dnsHijackAddresses } = require("../../core/network/dns-hijack");
const { reviewCompatibility } = require("./profile-compatibility");
const { profileField } = require("../../../shared/core/clash-core/profile-fields");
const { buildChoiceReview, matchingPinMembers, savedProxyChoices } = require("./proxy-group-preferences");
const { createTranslator } = require("../../../shared/core/i18n/language");
const { allowsLegacyTap, isTapDns } = require("../../../shared/core/network/legacy-tap-policy");
const { normalizeCoreType, CORE_TYPES } = require("../../../shared/core/clash-core/core-selection");
const { configApplyTimeout } = require("../../../shared/core/network/config-apply-policy");
const { lanForProfile } = require("../../../shared/core/network/profile-lan-policy");

/** @typedef {import("./profile-policy-types").ProfileConfig} ProfileConfig */
/** @typedef {import("./prepare-profile").PreparationDependencies} PreparationDependencies */
/** @typedef {import("./prepare-profile").PreparationSettings & {proxyCore?:string,legacyTapMode?:string,legacyTapEnabled?:boolean}} ApplySettings */
/** @typedef {{profiles:import("../../../shared/core/ipc/contracts").ProfileList,profilesPath:string,confData?:Record<string,unknown>|null,settings:ApplySettings,tunConfig?:ProfileConfig|null,mixinEnabled?:boolean,isCurrent?:()=>boolean,signal?:AbortSignal,requireTunOff?: boolean}} ApplyInput */
/** @typedef {import("./profile-view-contracts").ApplyEffects} ApplyEffects */
/** @typedef {import("./profile-view-contracts").ApplyDependencies} ApplyDependencies */
/** @typedef {import("./profile-view-contracts").ApplyResult} ApplyResult */

class ProfileApplyTiming {
    #report;
    #startedAt = Date.now();
    #stageStartedAt = this.#startedAt;
    #stage = "prepare";
    /** @param {(stage:string,duration:number)=>void} report */
    constructor(report) {
        this.#report = report;
    }
    /** @param {string} stage @param {number} duration */
    #publish(stage, duration) {
        try {
            this.#report(stage, duration);
        } catch (_error) {
            /* Diagnostics must never replace the configuration apply result. */
        }
    }
    /** @param {string} stage */
    enter(stage) {
        this.#publish(this.#stage, Date.now() - this.#stageStartedAt);
        this.#stage = stage;
        this.#stageStartedAt = Date.now();
    }
    finish() {
        this.#publish(this.#stage, Date.now() - this.#stageStartedAt);
        this.#publish("total", Date.now() - this.#startedAt);
    }
}
/** Holds application capabilities; cancellation and progress remain local to each apply. */
class ProfileApplication {
    #dependencies;
    #bindings;
    #preparation;
    /** @param {ApplyDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
        const { yaml, platform, clashApi, effects, messages } = dependencies;
        this.#bindings = { yaml, platform, clashApi, effects, messages };
        this.#preparation = new ProfilePreparation(dependencies);
    }
    /**
     * @param {Pick<ApplyDependencies["clashApi"],"selectProxy"|"getProxies">} clashApi
     * @param {NonNullable<import("../../../shared/core/ipc/contracts").ProfileEntry["selected"]>} selected
     * @param {ProfileConfig} config
     * @param {()=>boolean} isCurrent
     * @param {ApplyDependencies["onUnrestored"]} [onUnrestored]
     * @param {unknown} [coreType]
     */
    static async restoreGroups(clashApi, selected, config, isCurrent, onUnrestored, coreType) {
        if (!Array.isArray(selected)) return true;
        // A PUT to a Mihomo automatic group pins it. A saved Selector choice
        // must never become a pin on reload, even if the live snapshot fails.
        const automatic = new Map(
            normalizeCoreType(coreType) === CORE_TYPES.MIHOMO
                ? config["proxy-groups"]
                      ?.filter((group) => group.type === "url-test" || group.type === "fallback")
                      .map((group) => [group.name, group])
                : []
        );
        let choices = savedProxyChoices(selected).filter(
            (choice) => !choice.fixed || (!!choice.now && automatic.has(choice.name))
        );
        const review = buildChoiceReview(config, choices);
        /** @type {unknown} */
        let table;
        if (review) {
            try {
                const snapshot = await clashApi.getProxies();
                if (snapshot.status === 200) table = snapshot.data?.proxies;
                choices = review(snapshot);
            } catch {
                // An unavailable snapshot proves nothing. Leave unsafe choices
                // pending for a read-only review while restoring the others.
            }
            if (!isCurrent()) return false;
        }
        const results = await Promise.allSettled(
            choices.map(async ({ name, now, fixed }) => {
                if (!fixed && automatic.has(name)) return false;
                if (fixed && !matchingPinMembers(automatic.get(name), table)?.includes(now)) return false;
                const response = await clashApi.selectProxy(name, now);
                if (response && typeof response === "object" && "status" in response) {
                    const status = response.status;
                    return typeof status === "number" && Number.isInteger(status) && status >= 200 && status < 300;
                }
                return response !== false;
            })
        );
        const failed = choices.filter((_choice, index) => {
            const result = results[index];
            return result.status === "rejected" || !result.value;
        });
        if (failed.length && isCurrent()) onUnrestored?.(failed);
        return !failed.length;
    }
    // Retry only the already prepared body, never preparation, scripts or
    // post-acceptance effects. A later rejection cannot disprove a lost PUT.
    /** @param {{payload:string,lan?:object}} body @param {boolean} hasProviders @param {boolean} requestedTun */
    async #submit(body, hasProviders, requestedTun) {
        const { clashApi } = this.#bindings;
        const { retry, onUnconfirmedPut, waitForReview } = this.#dependencies;
        const timeout = configApplyTimeout({ hasProviders });
        // Preserve the first load's full budget. A timeout must neither spend
        // the remaining attempts nor start three more five-minute downloads.
        const delays = [1000, 2000, 4000];
        let sawTimeout = false;
        let rejected;
        for (let attempt = 0; attempt <= delays.length; attempt++) {
            if (attempt) {
                if (!retry?.current()) break;
                // Core may still be processing an earlier timed-out PUT.
                await retry.sleep(sawTimeout && attempt === delays.length ? 8000 : delays[attempt - 1]);
                if (!(await retry.verify())) break;
                await waitForReview?.();
                if (!retry.current()) break;
            }
            try {
                const response = await clashApi.putConfig(body, {
                    validateStatus: () => true,
                    timeout: attempt ? 10000 : timeout
                });
                const status = response?.status;
                if (!Number.isInteger(status) || status < 100 || status > 599)
                    throw Object.assign(Error("Invalid Core response status"), { code: "CFW_INVALID_CORE_RESPONSE" });
                if (!attempt || status === 204)
                    return {
                        status,
                        retried: !!attempt,
                        lanUnconfirmed:
                            !!response.data &&
                            typeof response.data === "object" &&
                            "lanUnconfirmed" in response.data &&
                            response.data.lanUnconfirmed === true
                    };
                rejected = status;
                if (status === 401 || status === 403) break;
            } catch (error) {
                const code = error && typeof error === "object" && "code" in error ? error.code : undefined;
                onUnconfirmedPut?.(code, requestedTun);
                if (code === "ERR_CANCELED") break;
                if (code === "ETIMEDOUT" || code === "ECONNABORTED") sawTimeout = true;
            }
        }
        return { rejected };
    }
    // PUT /configs may succeed even if the core could not populate an
    // external provider. An empty filtered set is not proof of a parse error.
    /** @param {ProfileConfig} config @param {AbortSignal|undefined} signal
     * @param {import("../../../shared/core/i18n/language").TranslationClient} labels */
    async #checkProviders(config, signal, labels) {
        const names = Object.entries(config["proxy-providers"] || {})
            .filter(([, entry]) => ["file", "http"].includes(String(profileField(entry, "type"))))
            .map(([name]) => name);
        if (!names.length) return;
        try {
            const { status, data } = await this.#bindings.clashApi.getProxyProviders({ timeout: 5000, signal });
            const providers = data?.providers;
            if (status !== 200 || !providers || typeof providers !== "object") return labels.providerReadbackFailed();
            const empty = names.filter((name) => {
                const row = profileField(providers, name);
                const nodes = profileField(row, "proxies");
                return profileField(row, "name") !== name || !Array.isArray(nodes) || !nodes.length;
            });
            if (empty.length) return labels.providerNodesMissing({ total: empty.length });
        } catch {
            return labels.providerReadbackFailed();
        }
    }
    /** @param {ApplyInput} input @returns {Promise<ApplyResult>} */
    async apply(input) {
        const { yaml, platform, clashApi, effects, messages } = this.#bindings;
        const isCurrent = input.isCurrent || (() => true);
        /** @type {ApplyResult["coreState"]} */
        let coreState = "not-submitted";
        const superseded = () => ({ success: false, coreState, message: null, superseded: true });
        if (!isCurrent()) return superseded();
        const timing = new ProfileApplyTiming((name, duration) => this.#dependencies.onTiming?.(name, duration));

        const { profiles, profilesPath } = input;
        const confData = input.confData || {};
        /** @type {"tap-start"|"tap-stop"|undefined} */
        let tapOperation;
        /** @type {NonNullable<ApplyResult["failedEffects"]>} */
        const failedEffects = [];
        /** @type {string[]} */
        const warnings = [];
        try {
            if (!(profiles.index >= 0)) {
                tapOperation = "tap-stop";
                if ((await effects.stopTap()) === false) throw Error("TAP stop refused");
                return { success: false, coreState, message: null };
            }
            const profile = profiles.files[profiles.index];
            if (!profile)
                throw Object.assign(new Error("Selected profile does not exist"), { code: "CFW_PROFILE_MISSING" });
            const source = await this.#dependencies.readProfileSource(profilesPath, profile.time);
            if (!isCurrent()) return superseded();
            if (
                (input.requireTunOff || this.#dependencies.wifiRuleCurrent) &&
                input.mixinEnabled &&
                Number(input.settings.mixinType) === 1
            ) {
                const labels = this.#dependencies.getLanguage?.() || createTranslator(1);
                return { success: false, coreState, message: labels.profileCoreUnknown() };
            }
            const {
                config: prepared,
                hasProviders,
                replaced,
                tapAuthorized
            } = await this.#preparation.prepare({
                ...input,
                source,
                profile: {
                    name: typeof profile.name === "string" ? profile.name : undefined,
                    url: typeof profile.url === "string" ? profile.url : undefined
                }
            });
            if (!isCurrent()) return superseded();
            const labels = this.#dependencies.getLanguage?.() || createTranslator(1);
            const review = reviewCompatibility(prepared, input.settings?.proxyCore, platform, labels);
            if (review.errors.length) return { success: false, coreState, message: review.errors.join("\n") };
            const { config } = review;
            warnings.push(...review.warnings);
            if (replaced?.length && normalizeCoreType(input.settings?.proxyCore) === CORE_TYPES.MIHOMO)
                warnings.push(labels.tunOverrideWarning({ fields: replaced.join(", ") }));
            const tun = config.tun || {};
            if (input.requireTunOff && tun.enable) {
                const labels = this.#dependencies.getLanguage?.() || createTranslator(1);
                return { success: false, coreState, message: labels.profileTunOverride() };
            }
            const dns = config.dns || {};
            const autoDetect = tun["auto-detect-interface"] || tun["macOS-auto-detect-interface"];
            let needsTap = false;
            const tapEligible =
                platform === "win32" && allowsLegacyTap(input.settings, tapAuthorized) && !tun.enable && isTapDns(dns);
            if (platform !== "linux" && tun.enable && !autoDetect && !config["interface-name"]) {
                config["interface-name"] = await effects.detectInterface();
                if (!isCurrent()) return superseded();
                if (!config["interface-name"])
                    return { success: false, coreState, message: messages.tunInterface ?? null };
            }
            if (tapEligible) {
                const installed = await effects.hasTap();
                if (!isCurrent()) return superseded();
                if (installed !== true && installed !== false)
                    throw Object.assign(new Error("TAP adapter status could not be verified"), {
                        code: "CFW_TAP_STATUS_UNKNOWN"
                    });
                needsTap = installed;
                if (input.requireTunOff && needsTap) {
                    const labels = this.#dependencies.getLanguage?.() || createTranslator(1);
                    return { success: false, coreState, message: labels.profileCoreUnknown() };
                }
                if (!config["interface-name"] && !tun["auto-detect-interface"]) {
                    let detected;
                    try {
                        detected = await effects.detectInterface();
                    } catch (error) {
                        if (needsTap) throw error;
                    }
                    if (!isCurrent()) return superseded();
                    if (detected) config["interface-name"] = detected;
                    else if (needsTap) return { success: false, coreState, message: messages.tapInterface ?? null };
                }
            }
            timing.enter("core-config");
            const submitted = yaml.stringify({ ...config, ipv6: confData.ipv6, "log-level": confData["log-level"] });
            if (this.#dependencies.verifySource) {
                const unchanged = await this.#dependencies.verifySource(source);
                if (!isCurrent()) return superseded();
                if (!unchanged) {
                    const labels = this.#dependencies.getLanguage?.() || createTranslator(1);
                    return { success: false, coreState, message: labels.profileFileChanged() };
                }
            }
            await this.#dependencies.waitForReview?.();
            if (!isCurrent()) return superseded();
            if (this.#dependencies.wifiRuleCurrent && !this.#dependencies.wifiRuleCurrent()) {
                const labels = this.#dependencies.getLanguage?.() || createTranslator(1);
                return { success: false, coreState, message: labels.profileWifiTunPending() };
            }
            // A transport error after dispatch cannot prove that Core rejected this payload.
            coreState = "unknown";
            const { status, rejected, retried, lanUnconfirmed } = await this.#submit(
                { payload: submitted, ...lanForProfile(config, input.settings.proxyCore) },
                hasProviders,
                tun.enable === true
            );
            if (!status) {
                if (!isCurrent()) return superseded();
                const labels = this.#dependencies.getLanguage?.() || createTranslator(1);
                const message = [
                    rejected && labels.profileSwitchStatus({ status: rejected }),
                    labels.profileCoreUnknown()
                ]
                    .filter(Boolean)
                    .join("\n");
                return { success: false, coreState, message };
            }
            timing.enter("network-effects");
            coreState = status === 204 ? "accepted" : "rejected";
            await this.#dependencies.waitForReview?.();
            if (!isCurrent()) return superseded();
            if (coreState === "rejected") {
                const labels = this.#dependencies.getLanguage?.() || createTranslator(1);
                return { success: false, coreState, status, message: labels.profileSwitchStatus({ status }) };
            }
            if (this.#dependencies.verifySource || retried) {
                const unchanged = retried
                    ? await this.#dependencies.retry?.verify()
                    : await this.#dependencies.verifySource?.(source);
                if (!isCurrent()) return superseded();
                if (!unchanged) {
                    const labels = this.#dependencies.getLanguage?.() || createTranslator(1);
                    return { success: false, coreState, changed: true, message: labels.profileFileChanged() };
                }
            }
            effects.setPayload(config, { tapAuthorized, submitted });
            effects.setProvidersVisible(hasProviders);
            if (lanUnconfirmed) failedEffects.push("lan");
            if (hasProviders && normalizeCoreType(input.settings.proxyCore) === CORE_TYPES.MIHOMO) {
                const warning = await this.#checkProviders(config, input.signal, labels);
                if (!isCurrent()) return superseded();
                if (warning) warnings.push(warning);
            }
            if (Array.isArray(profile.selected)) {
                // A stale group must not prevent the remaining groups or mode from restoring.
                const { onUnrestored } = this.#dependencies;
                const restored = await ProfileApplication.restoreGroups(
                    clashApi,
                    profile.selected,
                    config,
                    isCurrent,
                    onUnrestored,
                    input.settings.proxyCore
                );
                if (!restored && !onUnrestored) warnings.push(labels.profileGroupWarning());
                await this.#dependencies.waitForReview?.();
                if (!isCurrent()) return superseded();
            }
            if (typeof profile.mode === "string" && profile.mode) {
                try {
                    if ((await effects.switchMode(profile.mode)) === false) failedEffects.push("mode");
                } catch {
                    failedEffects.push("mode");
                }
            }
            await this.#dependencies.waitForReview?.();
            if (!isCurrent()) return superseded();
            if (tun.enable) {
                const addresses = dnsHijackAddresses(tun["dns-hijack"]);
                if (platform === "darwin" && addresses.length) {
                    try {
                        // A failed update must not erase ownership of an earlier DNS change.
                        const changed = await effects.setDns(addresses);
                        if (!isCurrent()) return superseded();
                        if (changed === true) effects.setDnsChanged(true);
                        else failedEffects.push("dns");
                    } catch {
                        failedEffects.push("dns");
                    }
                    if (!isCurrent()) return superseded();
                }
                if (platform === "win32" && tun.stack === "system") {
                    // The host acknowledges dispatch only. It renews in the background.
                    try {
                        if ((await effects.renewDhcp()) === false) warnings.push(labels.profileDhcpWarning());
                    } catch {
                        warnings.push(labels.profileDhcpWarning());
                    }
                }
            } else {
                try {
                    const reset = await effects.resetDns();
                    if (!isCurrent()) return superseded();
                    if (platform === "darwin" && reset === false) failedEffects.push("dns");
                    if (platform === "darwin" && reset === true) effects.setDnsChanged(false);
                } catch {
                    if (platform === "darwin") failedEffects.push("dns");
                }
            }
            if (!isCurrent()) return superseded();
            if (needsTap) {
                tapOperation = "tap-start";
                const started = await effects.startTap({ isCurrent, signal: input.signal });
                if (started === false || started === null) throw Error("TAP start refused");
            } else {
                tapOperation = "tap-stop";
                if ((await effects.stopTap()) === false) throw Error("TAP stop refused");
            }
            tapOperation = undefined;
            if (!isCurrent()) return superseded();
            if (failedEffects.length) {
                const reasons = failedEffects.map((effect) =>
                    effect === "mode"
                        ? labels.profileModeFailed()
                        : effect === "lan"
                          ? labels.profileLanFailed()
                          : labels.profileDnsFailed()
                );
                return {
                    success: false,
                    coreState,
                    coreApplied: true,
                    failedEffects,
                    message: [labels.profileEffectsFailed(), ...reasons].join("\n"),
                    ...(warnings.length ? { warnings } : {})
                };
            }
            return { success: true, coreState, message: null, ...(warnings.length ? { warnings } : {}) };
        } catch (error) {
            if (!isCurrent()) return superseded();
            const labels = this.#dependencies.getLanguage?.() || createTranslator(1);
            const details = error && typeof error === "object" ? error : {};
            const linePos = "linePos" in details ? details.linePos : undefined;
            const position = Array.isArray(linePos)
                ? linePos[0]
                : linePos && typeof linePos === "object" && "start" in linePos
                  ? linePos.start
                  : undefined;
            const location =
                position &&
                Number.isSafeInteger(position.line) &&
                position.line > 0 &&
                Number.isSafeInteger(position.col) &&
                position.col > 0
                    ? labels.profileErrorLocation({ line: position.line, column: position.col })
                    : "";
            const code = "code" in details && typeof details.code === "string" ? details.code : "";
            const name = "name" in details ? details.name : "";
            const keys = /** @type {const} */ ({
                CFW_PROFILE_NOT_MAPPING: "profileNotMapping",
                CFW_MIXIN_NOT_MAPPING: "mixinNotMapping",
                CFW_PROFILE_MISSING: "selectedProfileMissing",
                CFW_TAP_STATUS_UNKNOWN: "tapStatusUnknown"
            });
            const key = Object.hasOwn(keys, code) ? keys[/** @type {keyof typeof keys} */ (code)] : undefined;
            // Exceptions can include the original YAML, local paths and subscription data.
            let reason = labels.profilePreparationFailed();
            if (coreState === "unknown") reason = labels.profileCoreUnknown();
            else if (coreState === "accepted" || tapOperation) {
                if (tapOperation === "tap-start") reason = labels.profileTapStartFailed();
                else if (tapOperation === "tap-stop") reason = labels.profileTapStopFailed();
                else reason = labels.profileEffectsFailed();
                if (failedEffects.includes("mode")) reason += `\n${labels.profileModeFailed()}`;
                if (failedEffects.includes("dns")) reason += `\n${labels.profileDnsFailed()}`;
                if (failedEffects.includes("lan")) reason += `\n${labels.profileLanFailed()}`;
                if (tapOperation) failedEffects.push(tapOperation);
            } else if (key) reason = labels[key]();
            else if (name === "YAMLParseError") reason = labels.profileInvalidYaml();
            return {
                success: false,
                coreState,
                message: labels.profileApplyError({ reason, location }),
                ...(coreState === "accepted" ? { coreApplied: true } : {}),
                ...(warnings.length ? { warnings } : {}),
                ...(failedEffects.length ? { failedEffects } : {}),
                ...(tapOperation === "tap-start" ? { tapFailed: true } : {})
            };
        } finally {
            timing.finish();
        }
    }
}
/** @param {ApplyDependencies} dependencies */
function createProfileApplication(dependencies) {
    const application = new ProfileApplication(dependencies);
    return application.apply.bind(application);
}
module.exports = {
    ProfileApplication,
    createProfileApplication,
    dnsHijackAddresses
};
