// @ts-check
"use strict";

const {
    DEFAULT_YAML_MIXIN: DEFAULT_MIXIN,
    DEFAULT_CODE_MIXIN: DEFAULT_MIXIN_CODE
} = require("../../../shared/core/config/mixin-defaults");
const { parsePort } = require("./general-settings");

/** @typedef {Pick<import("./general-page-types").GeneralDependencies, "configFor" | "getLanguage" | "sessionFor" | "statusFor">} Dependencies */

/** Owns general configuration actions for one General page. */
class GeneralConfigurationActions {
    /** @param {import("./general-page-types").GeneralView} view @param {Dependencies} dependencies */
    constructor(view, dependencies) {
        this.view = view;
        this.dependencies = dependencies;
    }
    async handleEditMixin() {
        const current = this.dependencies.sessionFor(this.view).capture();
        const { mixinText = DEFAULT_MIXIN, mixinType = 0, mixinCode = DEFAULT_MIXIN_CODE } = this.view.settings;
        try {
            const { code = "" } = await this.view.$code({
                code: mixinType === 0 ? mixinText : mixinCode,
                language: mixinType === 0 ? "yaml" : "javascript",
                fontSize: this.view.settings.editorFontSize
            });
            if (current() && code !== (mixinType === 0 ? mixinText : mixinCode)) {
                if (mixinType === 0) this.view.settings.mixinText = code;
                else this.view.settings.mixinCode = code;
            }
        } catch (_error) {
            /* The code editor rejects on dismissal; retain the saved mixin. */
        }
    }
    async handleEditSSIDStrategyText() {
        const current = this.dependencies.sessionFor(this.view).capture();
        const original = this.view.settings.ssidStrategyText;
        try {
            const { code = "" } = await this.view.$code({
                code: original,
                language: "yaml",
                fontSize: this.view.settings.editorFontSize
            });
            if (current() && code !== original) {
                this.view.settings.ssidStrategyText = code;
                this.view.homeOperations.setSSIDOptions();
            }
        } catch (_error) {
            /* The code editor rejects on dismissal; retain the saved SSID policy. */
        }
    }
    handleAllowLANChange() {
        const { configFor } = this.dependencies;
        return configFor(this.view).toggleAllowLan();
    }
    handleIPV6Change() {
        const { configFor } = this.dependencies;
        return configFor(this.view).toggleIPv6();
    }
    async handleEditLogLevel() {
        const current = this.dependencies.sessionFor(this.view).capture();
        const { getLanguage, configFor } = this.dependencies;
        const labels = getLanguage();
        try {
            const levels = ["silent", "error", "warning", "info", "debug"];
            const [selection] = await this.view.$select({
                title: labels.changeLogLevel(),
                message: labels.silentDescribe(),
                items: labels.logLevelSelection()
            });
            const level = levels[selection];
            if (current() && !this.view.proxyBusy) await configFor(this.view).changeLogLevel(level);
        } catch (_error) {
            /* A dismissed selector or unavailable core leaves the last confirmed log level. */
        }
    }
    handleAutoLaunchSwitchClick() {
        const { configFor } = this.dependencies;
        return configFor(this.view).toggleAutoLaunch();
    }
    async handleEditMixedPort() {
        const current = this.dependencies.sessionFor(this.view).capture();
        const { getLanguage, configFor } = this.dependencies;
        if (this.view.proxyBusy) return false;
        const labels = getLanguage();
        let result;
        try {
            result = await this.view.$input({
                title: labels.changeMixedPort(),
                submitOnEnter: true,
                data: [
                    {
                        name: labels.newPort(),
                        key: "port",
                        placeholder: this.view.port,
                        value: "",
                        validate: (value) => (parsePort(value) !== null ? "" : labels.invalidPort())
                    }
                ],
                hint: "mixed = http + socks"
            });
        } catch (_cancelled) {
            return false;
        }
        const port = parsePort(result.port);
        if (port === null || !current() || this.view.proxyBusy) return false;
        return this.view.homeOperations.runProxyOperation("port", async () => {
            try {
                await configFor(this.view).changeMixedPort(port);
                return true;
            } catch (error) {
                const reason = error && typeof error === "object" && "reason" in error ? error.reason : "";
                const content =
                    reason === "unavailable"
                        ? labels.portUnavailable()
                        : reason === "rollback"
                          ? labels.mixedPortRollbackFailed()
                          : reason === "persist"
                            ? labels.mixedPortSaveFailed()
                            : labels.mixedPortChangeFailed();
                await this.view.$alert({ title: labels.changeMixedPort(), content });
                return false;
            } finally {
                if (current()) await this.view.setupComponent();
            }
        });
    }
    async handleEditBindAddress() {
        const current = this.dependencies.sessionFor(this.view).capture();
        const { getLanguage, configFor } = this.dependencies;
        const labels = getLanguage();
        try {
            const { address } = await this.view.$input({
                title: labels.changeBindAddress(),
                data: [
                    {
                        name: labels.newBindAddress(),
                        key: "address",
                        placeholder: this.view.bindAddress,
                        value: "",
                        validate: () => ""
                    }
                ],
                hint: labels.changeBindAddressDescribe()
            });
            if (current() && !this.view.proxyBusy) await configFor(this.view).changeBindAddress(address);
        } catch (_error) {
            /* Dismissal or a rejected core update is reconciled by setupComponent below. */
        }
        if (current()) this.view.setupComponent();
    }
    setupSwitches() {
        if (!this.view.autoLaunchPending) this.view.autoLaunchLoading = false;
        this.view.systemProxyLoading = false;
    }
    setupComponent() {
        const { statusFor } = this.dependencies;
        return statusFor(this.view).setupComponent();
    }
    invalidateCoreVersion() {
        const { statusFor } = this.dependencies;
        return statusFor(this.view).invalidateCoreVersion();
    }
    fetchCoreVersion() {
        const { statusFor } = this.dependencies;
        return statusFor(this.view).fetchCoreVersion();
    }
}
module.exports = { GeneralConfigurationActions };
