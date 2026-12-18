// @ts-check
"use strict";

const TAP_MODES = Object.freeze(["enabled", "mixin", "disabled"]);

class LegacyTapPolicy {
    /** @param {{legacyTapMode?:unknown,legacyTapEnabled?:unknown}} [settings] */
    resolveTapMode(settings = {}) {
        if (typeof settings.legacyTapMode === "string" && TAP_MODES.includes(settings.legacyTapMode))
            return settings.legacyTapMode;
        // The former default-on boolean cannot prove explicit permission for subscriptions.
        return settings.legacyTapEnabled === false ? "disabled" : "mixin";
    }

    /** @param {{enable?:unknown,listen?:unknown}|null|undefined} dns */
    isTapDns(dns) {
        if (dns?.enable !== true || typeof dns.listen !== "string") return false;
        const [host, port, extra] = dns.listen.split(":").map((part) => part.trim());
        return extra === undefined && ["", "0.0.0.0"].includes(host) && port === "53";
    }

    /** @param {Parameters<LegacyTapPolicy["resolveTapMode"]>[0]} settings @param {unknown} mixinAuthorized */
    allowsLegacyTap(settings, mixinAuthorized) {
        const mode = this.resolveTapMode(settings);
        return mode === "enabled" || (mode === "mixin" && mixinAuthorized === true);
    }
}

const policy = new LegacyTapPolicy();

module.exports = {
    LegacyTapPolicy,
    TAP_MODES,
    resolveTapMode: policy.resolveTapMode.bind(policy),
    isTapDns: policy.isTapDns.bind(policy),
    allowsLegacyTap: policy.allowsLegacyTap.bind(policy)
};
