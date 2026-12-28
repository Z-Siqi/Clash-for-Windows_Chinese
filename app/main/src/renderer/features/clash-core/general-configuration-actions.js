// @ts-check
"use strict";

const {
    DEFAULT_YAML_MIXIN: DEFAULT_MIXIN,
    DEFAULT_CODE_MIXIN: DEFAULT_MIXIN_CODE
} = require("../../../shared/core/config/mixin-defaults");
const { parsePort } = require("./general-settings");

/** @typedef {Pick<import("./general-page-types").GeneralDependencies, "configFor" | "getLanguage" | "sessionFor" | "statusFor">} Dependencies */

/** @typedef {import("./general-page-types").GeneralView} GeneralView */
/** @param {Dependencies} dependencies */
function createGeneralConfigurationMethods({ configFor, getLanguage, sessionFor, statusFor }) {
    return {
        /** @this {GeneralView} */
        async handleEditMixin() {
            const current = sessionFor(this).capture();
            const { mixinText = DEFAULT_MIXIN, mixinType = 0, mixinCode = DEFAULT_MIXIN_CODE } = this.settings;
            try {
                const { code = "" } = await this.$code({
                    code: mixinType === 0 ? mixinText : mixinCode,
                    language: mixinType === 0 ? "yaml" : "javascript",
                    fontSize: this.settings.editorFontSize
                });
                if (current() && code !== (mixinType === 0 ? mixinText : mixinCode)) {
                    if (mixinType === 0) this.settings.mixinText = code;
                    else this.settings.mixinCode = code;
                }
            } catch (_error) {
                /* The code editor rejects on dismissal; retain the saved mixin. */
            }
        },
        /** @this {GeneralView} */
        async handleEditSSIDStrategyText() {
            const current = sessionFor(this).capture();
            const original = this.settings.ssidStrategyText;
            try {
                const { code = "" } = await this.$code({
                    code: original,
                    language: "yaml",
                    fontSize: this.settings.editorFontSize
                });
                if (current() && code !== original) {
                    this.settings.ssidStrategyText = code;
                    this.homeOperations.setSSIDOptions();
                }
            } catch (_error) {
                /* The code editor rejects on dismissal; retain the saved SSID policy. */
            }
        },
        /** @this {GeneralView} */
        handleAllowLANChange() {
            return configFor(this).toggleAllowLan();
        },
        /** @this {GeneralView} */
        handleIPV6Change() {
            return configFor(this).toggleIPv6();
        },
        /** @this {GeneralView} */
        async handleEditLogLevel() {
            const current = sessionFor(this).capture();
            const labels = getLanguage();
            try {
                const levels = ["silent", "error", "warning", "info", "debug"];
                const [selection] = await this.$select({
                    title: labels.changeLogLevel(),
                    message: labels.silentDescribe(),
                    items: labels.logLevelSelection()
                });
                const level = levels[selection];
                if (current() && !this.proxyBusy) await configFor(this).changeLogLevel(level);
            } catch (_error) {
                /* A dismissed selector or unavailable core leaves the last confirmed log level. */
            }
        },
        /** @this {GeneralView} */
        handleAutoLaunchSwitchClick() {
            return configFor(this).toggleAutoLaunch();
        },
        /** @this {GeneralView} */
        async handleEditMixedPort() {
            const current = sessionFor(this).capture();
            if (this.proxyBusy) return false;
            const labels = getLanguage();
            let result;
            try {
                result = await this.$input({
                    title: labels.changeMixedPort(),
                    submitOnEnter: true,
                    data: [
                        {
                            name: labels.newPort(),
                            key: "port",
                            placeholder: parsePort(this.port) ?? "",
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
            if (port === null || !current() || this.proxyBusy) return false;
            return this.homeOperations.runProxyOperation("port", async () => {
                try {
                    const previous = this.port;
                    await configFor(this).changeMixedPort(port);
                    if (previous !== port && this.homeState?.tapActive) await this.homeOperations.rebindActiveTap(port);
                    return true;
                } catch (error) {
                    const reason = error && typeof error === "object" && "reason" in error ? error.reason : "";
                    const content =
                        reason === "check"
                            ? labels.mixedPortCheckFailed()
                            : reason === "verify"
                              ? labels.mixedPortVerifyFailed()
                              : reason === "unconfirmed"
                                ? labels.mixedPortFilesUnconfirmed()
                                : reason === "unknown"
                                  ? labels.mixedPortCheckUnknown()
                                  : reason === "unavailable"
                                    ? labels.portUnavailable()
                                    : reason === "rollback"
                                      ? labels.mixedPortRollbackFailed()
                                      : reason === "persist"
                                        ? labels.mixedPortSaveFailed()
                                        : labels.mixedPortChangeFailed();
                    await this.$alert({ title: labels.changeMixedPort(), content });
                    return false;
                } finally {
                    if (current()) await this.setupComponent();
                }
            });
        },
        /** @this {GeneralView} */
        async handleEditBindAddress() {
            const current = sessionFor(this).capture();
            const labels = getLanguage();
            try {
                const { address } = await this.$input({
                    title: labels.changeBindAddress(),
                    data: [
                        {
                            name: labels.newBindAddress(),
                            key: "address",
                            placeholder: this.bindAddress,
                            value: "",
                            validate: () => ""
                        }
                    ],
                    hint: labels.changeBindAddressDescribe()
                });
                if (current() && !this.proxyBusy) await configFor(this).changeBindAddress(address);
            } catch (_error) {
                /* Dismissal or a rejected core update is reconciled by setupComponent below. */
            }
            if (current()) this.setupComponent();
        },
        /** @this {GeneralView} */
        setupSwitches() {
            if (!this.autoLaunchPending) this.autoLaunchLoading = false;
            this.systemProxyLoading = false;
        },
        /** @this {GeneralView} */
        setupComponent() {
            return statusFor(this).setupComponent();
        },
        /** @this {GeneralView} */
        invalidateCoreVersion() {
            return statusFor(this).invalidateCoreVersion();
        },
        /** @this {GeneralView} */
        fetchCoreVersion() {
            return statusFor(this).fetchCoreVersion();
        }
    };
}

module.exports = { createGeneralConfigurationMethods };
