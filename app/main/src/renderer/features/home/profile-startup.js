// @ts-check
"use strict";

/** @typedef {{code: string, unavailable?: boolean, source?: string, reason?: string, requiresReview?: boolean}} ProfileRecoveryState */
/** @typedef {{recovery?: {source?: string, reason?: string, requiresReview?: boolean}}} PreparedProfiles */
/** @typedef {{initialize: () => Promise<PreparedProfiles | undefined>, load: () => unknown, publishRecovery: (recovery: ProfileRecoveryState | null) => void}} ProfileStartupDependencies */

class ProfileStartup {
    /** @param {ProfileStartupDependencies} dependencies */
    constructor({ initialize, load, publishRecovery }) {
        this.initialize = initialize;
        this.load = load;
        this.publishRecovery = publishRecovery;
    }
    async prepare() {
        try {
            const profiles = await this.initialize();
            await this.load();
            this.publishRecovery(profiles?.recovery ? { code: "CFW_PROFILES_RECOVERED", ...profiles.recovery } : null);
            return true;
        } catch (error) {
            const candidate = error && typeof error === "object" && "code" in error ? error.code : undefined;
            const code =
                typeof candidate === "string" && /^CFW_PROFILES_[A-Z_]+$/.test(candidate)
                    ? candidate
                    : "CFW_PROFILES_UNAVAILABLE";
            this.publishRecovery({ code, unavailable: true });
            return false;
        }
    }
}
module.exports = { ProfileStartup };
