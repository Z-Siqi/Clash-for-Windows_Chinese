// @ts-check
"use strict";

/** @typedef {Pick<import("./general-page-types").GeneralDependencies, "cache" | "coreConfigRepository" | "getLanguage" | "keys" | "platform" | "sessionFor">} Dependencies */

/** Owns general maintenance actions for one General page. */
class GeneralMaintenanceActions {
    /** @param {import("./general-page-types").GeneralView} view @param {Dependencies} dependencies */
    constructor(view, dependencies) {
        this.view = view;
        this.dependencies = dependencies;
    }
    handleGeoipDatabaseUpdate() {
        this.view.updateGeoipDB();
    }
    async autoFix() {
        const current = this.dependencies.sessionFor(this.view).capture();
        const { coreConfigRepository } = this.dependencies;
        try {
            await coreConfigRepository.reset(this.view.clashPath);
        } catch (_error) {
            /* Reset may race an unavailable directory; reload reinitializes the configuration. */
        }
        if (current()) await this.view.reloadElectron();
    }
    async updateGeoipDB() {
        const current = this.dependencies.sessionFor(this.view).capture();
        const { getLanguage, coreConfigRepository, cache, keys, platform } = this.dependencies;
        const labels = getLanguage();
        if (platform.isWindows()) {
            this.view.$alert({ content: labels.updatingDbNotAllowedCFW(), title: labels.note() });
            return;
        }
        const originalTime = this.view.geoipUpdateTime;
        if (this.view.geoipUpdating) return;
        this.view.geoipUpdating = true;
        let started = false;
        try {
            const { url = "", token = "" } = await this.view.$input({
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
            if (!this.view.clashPath) return;
            if (!token && !url) return;
            started = true;
            this.view.geoipUpdateTime = `${labels.updating()}... (0%)`;
            await coreConfigRepository.updateGeoip(this.view.clashPath, { url, token }, (percent) => {
                if (!current()) return;
                this.view.geoipUpdateTime =
                    percent === 1 ? labels.restartingCore() : `${labels.updating()}... (${Math.round(100 * percent)}%)`;
            });
            if (current()) await this.view.homeOperations.handlerRestartClash();
        } catch (_error) {
            if (current()) {
                this.view.geoipUpdateTime = originalTime;
                if (started) this.view.$alert({ content: labels.downloadDbErrGeoIP() });
            }
        } finally {
            this.view.geoipUpdating = false;
        }
    }
}
module.exports = { GeneralMaintenanceActions };
