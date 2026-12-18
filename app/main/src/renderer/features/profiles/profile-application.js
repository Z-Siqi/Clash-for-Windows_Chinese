// @ts-check
"use strict";

const { ProfilePreparation } = require("./prepare-profile");
const { createTranslator } = require("../../../shared/core/i18n/language");
const { allowsLegacyTap, isTapDns } = require("../../../shared/core/network/legacy-tap-policy");
const { normalizeCoreType, CORE_TYPES } = require("../../../shared/core/clash-core/core-selection");
const { configApplyTimeout } = require("../../../shared/core/network/config-apply-policy");

/** @typedef {import("./profile-policy-types").ProfileConfig} ProfileConfig */
/** @typedef {import("./prepare-profile").PreparationDependencies} PreparationDependencies */
/** @typedef {import("./prepare-profile").PreparationSettings & {proxyCore?:string,legacyTapMode?:string,legacyTapEnabled?:boolean}} ApplySettings */
/** @typedef {{profiles:import("../../../shared/core/ipc/contracts").ProfileList,profilesPath:string,confData?:Record<string,unknown>|null,settings:ApplySettings,tunConfig?:ProfileConfig|null,mixinEnabled?:boolean,isCurrent?:()=>boolean,signal?:AbortSignal}} ApplyInput */
/** @typedef {import("./profile-view-contracts").ApplyEffects} ApplyEffects */
/** @typedef {import("./profile-view-contracts").ApplyDependencies} ApplyDependencies */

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
    /** @param {string[]} [hijacks] */
    static dnsHijackAddresses(hijacks = []) {
        return hijacks.reduce(
            /** @param {string[]} addresses */ (addresses, value) => {
                const [host, port] = value.split(":");
                if (port === "53" || port === undefined) {
                    if (host === "any") addresses.push("8.8.8.8");
                    else if (/\d+\.\d+\.\d+\.\d+/.test(host)) addresses.push(host);
                }
                return addresses;
            },
            []
        );
    }
    /** @param {ApplyInput} input */
    async apply(input) {
        const { yaml, platform, clashApi, effects, messages } = this.#bindings;
        const isCurrent = input.isCurrent || (() => true);
        const superseded = () => ({ success: false, message: null, superseded: true });
        if (!isCurrent()) return superseded();
        const timing = new ProfileApplyTiming((name, duration) => this.#dependencies.onTiming?.(name, duration));

        const { profiles, profilesPath } = input;
        const confData = input.confData || {};
        if (!(profiles.index >= 0)) {
            await effects.stopTap();
            return { success: false, message: null };
        }
        let success = false;
        let message = null;
        let tapStarting = false;
        try {
            const profile = profiles.files[profiles.index];
            if (!profile)
                throw Object.assign(new Error("Selected profile does not exist"), { code: "CFW_PROFILE_MISSING" });
            const source = await this.#dependencies.readProfileSource(profilesPath, profile.time);
            if (!isCurrent()) return superseded();
            const { config, hasProviders, tapAuthorized } = await this.#preparation.prepare({
                ...input,
                source,
                profile: {
                    name: typeof profile.name === "string" ? profile.name : undefined,
                    url: typeof profile.url === "string" ? profile.url : undefined
                }
            });
            if (!isCurrent()) return superseded();
            const tun = config.tun || {};
            // The packaged Mihomo passes syntax validation for this unsupported
            // combination, then panics when creating the redirect listener.
            if (
                platform === "linux" &&
                normalizeCoreType(input.settings?.proxyCore) === CORE_TYPES.MIHOMO &&
                tun.enable === true &&
                tun["auto-redirect"] === true &&
                tun["auto-route"] !== true
            ) {
                throw Object.assign(new Error("Auto Redir requires automatic routing"), {
                    code: "CFW_AUTO_REDIRECT_ROUTE"
                });
            }
            const dns = config.dns || {};
            const autoDetect = tun["auto-detect-interface"] || tun["macOS-auto-detect-interface"];
            let needsTap = false;
            const tapEligible =
                platform === "win32" && allowsLegacyTap(input.settings, tapAuthorized) && !tun.enable && isTapDns(dns);
            if (platform !== "linux" && tun.enable && !autoDetect && !config["interface-name"]) {
                config["interface-name"] = await effects.detectInterface();
                if (!isCurrent()) return superseded();
                if (!config["interface-name"]) return { success: false, message: messages.tunInterface };
            }
            if (tapEligible) {
                needsTap = await effects.hasTap();
                if (!isCurrent()) return superseded();
                if (needsTap !== true && needsTap !== false)
                    throw Object.assign(new Error("TAP adapter status could not be verified"), {
                        code: "CFW_TAP_STATUS_UNKNOWN"
                    });
                if (!config["interface-name"] && !tun["auto-detect-interface"]) {
                    let detected;
                    try {
                        detected = await effects.detectInterface();
                    } catch (error) {
                        if (needsTap) throw error;
                    }
                    if (!isCurrent()) return superseded();
                    if (detected) config["interface-name"] = detected;
                    else if (needsTap) return { success: false, message: messages.tapInterface };
                }
            }
            timing.enter("core-config");
            const submitted = yaml.stringify({ ...config, ipv6: confData.ipv6, "log-level": confData["log-level"] });
            const response = await clashApi.putConfig(
                {
                    payload: submitted
                },
                { validateStatus: () => true, timeout: configApplyTimeout({ hasProviders }) }
            );
            timing.enter("network-effects");
            success = response.status === 204;
            const responseMessage =
                response.data && typeof response.data === "object" && "message" in response.data
                    ? response.data.message
                    : undefined;
            message =
                (typeof responseMessage === "string" && responseMessage) ||
                (this.#dependencies.getLanguage?.() || createTranslator(1)).profileSwitchStatus({
                    status: response.status
                });
            if (success) effects.setPayload(config, { tapAuthorized, submitted });
            if (!isCurrent()) return superseded();
            if (!success) {
                return { success, message };
            }
            effects.setProvidersVisible(hasProviders);
            if (Array.isArray(profile.selected)) {
                // A stale group must not prevent the remaining groups or mode from restoring.
                await Promise.allSettled(
                    profile.selected
                        .filter((item) => item && typeof item.name === "string" && typeof item.now === "string")
                        .map(({ name, now }) => clashApi.selectProxy(name, now))
                );
                if (!isCurrent()) return superseded();
            }
            if (typeof profile.mode === "string" && profile.mode) await effects.switchMode(profile.mode);
            if (!isCurrent()) return superseded();
            if (tun.enable) {
                const hijacks = tun["dns-hijack"];
                const addresses = ProfileApplication.dnsHijackAddresses(
                    Array.isArray(hijacks) ? hijacks.filter((value) => typeof value === "string") : []
                );
                if (addresses.length) {
                    try {
                        await effects.setDns(addresses);
                        effects.setDnsChanged(true);
                    } catch (_error) {
                        effects.setDnsChanged(false);
                    }
                    if (!isCurrent()) return superseded();
                }
                if (platform === "win32" && tun.stack === "system") await effects.renewDhcp();
            } else await effects.resetDns();
            if (!isCurrent()) return superseded();
            if (needsTap) {
                tapStarting = true;
                await effects.startTap({ isCurrent, signal: input.signal });
            } else await effects.stopTap();
            if (!isCurrent()) return superseded();
            return { success: true, message: null };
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
                position && typeof position.line === "number" && typeof position.col === "number"
                    ? labels.profileErrorLocation({ line: position.line, column: position.col })
                    : "";
            const code = "code" in details && typeof details.code === "string" ? details.code : "";
            const name = "name" in details ? details.name : "";
            const errorMessage = "message" in details ? String(details.message) : String(error);
            const keys = /** @type {const} */ ({
                CFW_PROFILE_NOT_MAPPING: "profileNotMapping",
                CFW_MIXIN_NOT_MAPPING: "mixinNotMapping",
                CFW_PROFILE_MISSING: "selectedProfileMissing",
                CFW_AUTO_REDIRECT_ROUTE: "autoRedirectNeedsAutoRoute",
                CFW_TAP_STATUS_UNKNOWN: "tapStatusUnknown"
            });
            const key = Object.hasOwn(keys, code) ? keys[/** @type {keyof typeof keys} */ (code)] : undefined;
            // Localize owned validation failures; keep third-party diagnostics intact.
            const reason = key
                ? labels[key]()
                : name === "YAMLParseError"
                  ? `${labels.profileInvalidYaml()}\n\n${errorMessage}`
                  : errorMessage;
            return {
                success: false,
                message: labels.profileApplyError({ reason, location }),
                ...(tapStarting ? { tapFailed: true, coreApplied: true } : {})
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
    dnsHijackAddresses: ProfileApplication.dnsHijackAddresses
};
