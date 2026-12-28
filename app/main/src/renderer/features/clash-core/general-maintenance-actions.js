// @ts-check
"use strict";

/** @typedef {Pick<import("./general-page-types").GeneralDependencies, "cache" | "coreConfigRepository" | "getLanguage" | "keys" | "platform" | "sessionFor">} Dependencies */

/** @typedef {import("./general-page-types").GeneralView} GeneralView */
/** @param {Dependencies} dependencies */
function createGeneralMaintenanceMethods({ cache, coreConfigRepository, getLanguage, keys, platform, sessionFor }) {
    return {
        /** @this {GeneralView} */
        handleGeoipDatabaseUpdate() {
            this.updateGeoipDB();
        },
        /** @this {GeneralView} */
        async autoFix() {
            const current = sessionFor(this).capture();
            try {
                await coreConfigRepository.reset(this.clashPath);
            } catch (_error) {
                /* Reset may race an unavailable directory; reload reinitializes the configuration. */
            }
            if (current()) await this.reloadElectron();
        },
        /** @this {GeneralView} */
        async updateGeoipDB() {
            const current = sessionFor(this).capture();
            const labels = getLanguage();
            if (platform.isWindows()) {
                this.$alert({ content: labels.updatingDbNotAllowedCFW(), title: labels.note() });
                return;
            }
            const originalTime = this.geoipUpdateTime;
            if (this.geoipUpdating) return;
            this.geoipUpdating = true;
            let started = false;
            try {
                const { url = "", token = "" } = await this.$input({
                    title: labels.updateDbGeoIP(),
                    data: [
                        {
                            name: labels.maxMindLicenseKey(),
                            key: "token",
                            placeholder: "",
                            value: cache.get(keys.GEOIP_TOKEN) || ""
                        },
                        {
                            name: "URL",
                            key: "url",
                            placeholder: "",
                            value:
                                cache.get(keys.GEOIP_URL) ||
                                "https://github.com/Dreamacro/maxmind-geoip/releases/latest/download/Country.mmdb"
                        }
                    ],
                    hint: labels.inputFieldAlternative()
                });
                if (!current()) return;
                cache.put(keys.GEOIP_TOKEN, token);
                cache.put(keys.GEOIP_URL, url);
                if (!this.clashPath) return;
                if (!token && !url) return;
                started = true;
                this.geoipUpdateTime = `${labels.updating()}... (0%)`;
                await coreConfigRepository.updateGeoip(this.clashPath, { url, token }, (percent) => {
                    if (!current()) return;
                    this.geoipUpdateTime =
                        percent === 1
                            ? labels.restartingCore()
                            : `${labels.updating()}... (${Math.round(100 * percent)}%)`;
                });
                if (current()) await this.homeOperations.handlerRestartClash();
            } catch (_error) {
                if (current()) {
                    this.geoipUpdateTime = originalTime;
                    if (started) this.$alert({ content: labels.downloadDbErrGeoIP() });
                }
            } finally {
                this.geoipUpdating = false;
            }
        }
    };
}

module.exports = { createGeneralMaintenanceMethods };
