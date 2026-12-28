// @ts-check
"use strict";

const { TAP_MODES } = require("../../../shared/core/network/legacy-tap-policy");
const { isIPv4 } = require("../../../shared/core/network/browser-ip");

/** @typedef {Pick<import("./general-page-types").GeneralDependencies, "cache" | "configFor" | "getLanguage" | "keys" | "platform" | "sessionFor" | "statusFor" | "utilities">} Dependencies */

/** @typedef {import("./general-page-types").GeneralView} GeneralView */
/** @param {Dependencies} dependencies */
function createGeneralNetworkMethods({
    cache,
    configFor,
    getLanguage,
    keys,
    platform,
    sessionFor,
    statusFor,
    utilities
}) {
    return {
        /** @this {GeneralView} @param {string} mode */
        handleTapModeChange(mode) {
            if (this.proxyBusy || !TAP_MODES.includes(mode)) return false;
            return this.homeOperations.requestProfileToggle("tap", mode);
        },
        /** @this {GeneralView} @param {unknown} value */
        handleTapMulticastChange(value) {
            if (this.proxyBusy || typeof value !== "boolean") return false;
            return this.homeOperations.requestProfileToggle("tapMulticast", value);
        },
        /** @this {GeneralView} */
        refreshTapStatus() {
            return statusFor(this).refreshTapStatus();
        },
        /** @this {GeneralView} */
        refreshFirewallStatus() {
            return statusFor(this).refreshFirewallStatus();
        },
        /** @this {GeneralView} */
        handleAddFirewallRules() {
            return configFor(this).toggleFirewall();
        },
        /** @this {GeneralView} */
        async handleMixinSwitchClick() {
            return this.homeOperations.requestProfileToggle("mixin", !this.isMixinEnable);
        },
        /** @this {GeneralView} */
        async handleTunSwitchClick() {
            return this.homeOperations.requestProfileToggle("tun", !this.isTunEnable);
        },
        /** @this {GeneralView} */
        async handleSystemProxySwitchClick() {
            const current = sessionFor(this).capture();
            const labels = getLanguage();
            if (this.systemProxyBusy || this.proxyBusy) return;
            const next = !this.isSystemProxyOn;
            if (
                !(await this.homeOperations.requestSystemProxy(next)) &&
                current() &&
                platform.isMacOS() &&
                this.isLocalMode
            ) {
                const { response } = await utilities.showMessageBox({
                    type: "error",
                    message: `${labels.makeSureYouHave()}${this.serviceNeedUpdate ? labels.updated() : labels.installed()} ${labels.serviceModeCtrlSysProxy()}`,
                    buttons: [
                        `${this.serviceNeedUpdate ? labels.update() : labels.install()} ${labels.now()}`,
                        labels.later()
                    ]
                });
                try {
                    if (response === 0 && current()) {
                        await this.applyServiceChange(this.serviceNeedUpdate ? "update" : "install");
                    }
                } catch (error) {
                    const [selection] = await this.$select({
                        title: `${labels.failTo()}${this.serviceNeedUpdate ? labels.update() : labels.install()} ${labels.server()}`,
                        message: error instanceof Error ? error.message : String(error),
                        items: [labels.reloadAPP(), labels.cancel()]
                    });
                    if (selection === 0 && current()) this.reloadElectron();
                }
            }
        },
        /** @this {GeneralView} */
        async installTapDevice() {
            if (!platform.isWindows() || this.proxyBusy) return false;
            this.isTapManagementVisible = true;
            await this.refreshTapStatus();
        },
        /** @this {GeneralView} @param {number} selection */
        async handleTapManagementAction(selection) {
            const current = sessionFor(this).capture();
            if (!platform.isWindows() || this.proxyBusy || ![0, 1, 2].includes(selection)) return false;
            const labels = getLanguage();
            return this.homeOperations.runProxyOperation("tap", async () => {
                if (!current()) return false;
                try {
                    if (selection === 2) {
                        const saved = cache.get(keys.TAP_INFO);
                        const { ip, subnet, gateway } =
                            typeof saved === "object" && saved
                                ? /** @type {{ip?:unknown,subnet?:unknown,gateway?:unknown}} */ (saved)
                                : {};
                        try {
                            const result = await this.$input({
                                title: labels.deviceTAP(),
                                data: [
                                    {
                                        name: labels.IPaddress(),
                                        key: "ip",
                                        placeholder: "10.0.0.1",
                                        value: ip ?? "",
                                        validate: (value) =>
                                            value === "" || isIPv4(value) ? "" : labels.ipv4Required()
                                    },
                                    {
                                        name: labels.subnetMask(),
                                        key: "subnet",
                                        placeholder: "255.255.255.0",
                                        value: subnet ?? "",
                                        validate: (value) =>
                                            value === "" || isIPv4(value) ? "" : labels.ipv4Required()
                                    },
                                    {
                                        name: labels.defaultGateway(),
                                        key: "gateway",
                                        placeholder: "10.0.0.0",
                                        value: gateway ?? "",
                                        validate: (value) =>
                                            value === "" || isIPv4(value) ? "" : labels.ipv4Required()
                                    }
                                ],
                                hint: labels.reinstallDescribeWithTAP()
                            });
                            if (!current()) return false;
                            cache.put(keys.TAP_INFO, result);
                        } catch (_error) {
                            /* Dismissal preserves the previous TAP installation options. */
                        }
                    }
                    if (selection !== 2) {
                        let setupError = "";
                        const failed = selection === 0 ? labels.notInstallTapDevice() : labels.notRemoveTapDevice();
                        try {
                            const receipt = await this.homeOperations.setupTapDevice(selection === 0);
                            if (!current() || "superseded" in receipt || !receipt.canRefresh()) return false;
                            const setup = receipt.result;
                            if (setup && typeof setup === "object") {
                                const reasons = /** @type {const} */ ({
                                    CFW_TAP_TIMEOUT: "tapSetupTimedOut",
                                    CFW_TAP_ARCH: "tapSetupArchitecture",
                                    CFW_TAP_RESTART: "tapSetupRestart",
                                    CFW_TAP_INCOMPLETE: "tapSetupIncomplete",
                                    CFW_TAP_MISSING: "tapSetupMissing"
                                });
                                const code = setup.setupFailed;
                                setupError = Object.hasOwn(reasons, code)
                                    ? labels[reasons[/** @type {keyof typeof reasons} */ (code)]]()
                                    : failed;
                            } else if (setup !== true) setupError = failed;
                        } catch {
                            // Main reports post-stop installer failures as data. A
                            // rejected request may still own a process unknown to Home.
                            // Only refresh driver status in finally, never issue STOP again.
                            if (!current()) return false;
                            throw new Error(failed);
                        }
                        // A cancelled elevation can leave the driver installed after
                        // its owned process was stopped. Reapply the current policy.
                        const result = await this.homeOperations.refreshTapAfterSetup(
                            setupError ? undefined : selection === 0,
                            current
                        );
                        if (!current() || result.superseded) return false;
                        if (setupError || !result.success)
                            throw new Error(
                                [setupError, result.success ? "" : result.message || labels.tapStatusUnknown()]
                                    .filter(Boolean)
                                    .join("\n")
                            );
                        utilities.notify(
                            labels.success(),
                            selection === 0 ? labels.tapDeviceInstalled() : labels.tapDeviceRemoved(),
                            true
                        );
                    }
                    return true;
                } finally {
                    if (current()) await this.refreshTapStatus();
                }
            });
        }
    };
}

module.exports = { createGeneralNetworkMethods };
