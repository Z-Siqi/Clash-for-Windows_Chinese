// @ts-check
"use strict";

/** @typedef {"profileLocalFile" | "profileMissingFile" | "profileEmptyHost"} ProfileDisplayLabel */
/** @typedef {{labels: {translate: (key: ProfileDisplayLabel) => string, locale: () => string}, dates: {relative: (modified: number, now: unknown, locale: string) => string, expired: (modified: number, hours: number) => boolean}}} DisplayDependencies */

// Profile metadata stays opaque and unchanged. Read the current locale during
// every render so language switches update both placeholders and relative ages.
class ProfileDisplayPolicy {
    #dependencies;
    /** @param {DisplayDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }
    /** @param {unknown} value */
    domain(value) {
        const local = () => this.#dependencies.labels.translate("profileLocalFile");
        if (typeof value !== "string") return local();
        try {
            const url = new URL(value);
            return url.protocol === "file:"
                ? local()
                : url.host || this.#dependencies.labels.translate("profileEmptyHost");
        } catch (_invalid) {
            return local();
        }
    }
    /** @param {string} name @param {Record<string, number>} times @param {unknown} now */
    age(name, times, now) {
        try {
            const modified = times[name];
            if (modified === undefined) return "";
            return modified
                ? this.#dependencies.dates.relative(modified, now, this.#dependencies.labels.locale())
                : this.#dependencies.labels.translate("profileMissingFile");
        } catch (_invalid) {
            return "";
        }
    }
    /** @param {{time?: string, interval?: number}} profile @param {Record<string, number>} times */
    expired({ time, interval }, times) {
        if (interval !== undefined && interval > 0 && time) {
            try {
                const modified = times[time];
                if (modified) return this.#dependencies.dates.expired(modified, interval);
            } catch (_invalid) {
                // An invalid optional timestamp must not request an update.
            }
        }
        return false;
    }
}

module.exports = { ProfileDisplayPolicy };
