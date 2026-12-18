// @ts-check
"use strict";

const { TAP_MODES } = require("../../../shared/core/network/legacy-tap-policy");
const { isIPv4 } = require("../../../shared/core/network/browser-ip");

/** @typedef {Pick<import("./general-page-types").GeneralDependencies, "cache" | "configFor" | "getLanguage" | "keys" | "platform" | "sessionFor" | "statusFor" | "utilities">} Dependencies */

/** Owns general network actions for one General page. */
class GeneralNetworkActions {
    /** @param {import("./general-page-types").GeneralView} view @param {Dependencies} dependencies */
    constructor(view, dependencies) {
        this.view = view;
        this.dependencies = dependencies;
    }
    /** @param {string} mode */
    handleTapModeChange(mode) {
        if (this.view.proxyBusy || !TAP_MODES.includes(mode)) return false;
        return this.view.homeOperations.requestProfileToggle("tap", mode);
    }
    /** @param {unknown} value */
    handleTapMulticastChange(value) {
        if (this.view.proxyBusy || typeof value !== "boolean") return false;
        return this.view.homeOperations.requestProfileToggle("tapMulticast", value);
    }
    refreshTapStatus() {
        const { statusFor } = this.dependencies;
        return statusFor(this.view).refreshTapStatus();
    }
    refreshFirewallStatus() {
        const { statusFor } = this.dependencies;
        return statusFor(this.view).refreshFirewallStatus();
    }
    handleAddFirewallRules() {
        const { configFor } = this.dependencies;
        return configFor(this.view).toggleFirewall();
    }
    async handleMixinSwitchClick() {
        return this.view.homeOperations.requestProfileToggle("mixin", !this.view.isMixinEnable);
    }
    async handleTunSwitchClick() {
        return this.view.homeOperations.requestProfileToggle("tun", !this.view.isTunEnable);
    }
    async handleSystemProxySwitchClick() {
        const current = this.dependencies.sessionFor(this.view).capture();
        const { getLanguage, platform, utilities } = this.dependencies;
        const labels = getLanguage();
        if (this.view.systemProxyBusy || this.view.proxyBusy) return;
        const next = !this.view.isSystemProxyOn;
        if (
            !(await this.view.homeOperations.requestSystemProxy(next)) &&
            current() &&
            platform.isMacOS() &&
            this.view.isLocalMode
        ) {
            const { response } = await utilities.showMessageBox({
                type: "error",
                message: `${labels.makeSureYouHave()}${this.view.serviceNeedUpdate ? labels.updated() : labels.installed()} ${labels.serviceModeCtrlSysProxy()}`,
                buttons: [
                    `${this.view.serviceNeedUpdate ? labels.update() : labels.install()} ${labels.now()}`,
                    labels.later()
                ]
            });
            try {
                if (response === 0 && current()) {
                    await this.view.applyServiceChange(this.view.serviceNeedUpdate ? "update" : "install");
                }
            } catch (error) {
                const [selection] = await this.view.$select({
                    title: `${labels.failTo()}${this.view.serviceNeedUpdate ? labels.update() : labels.install()} ${labels.server()}`,
                    message: error instanceof Error ? error.message : String(error),
                    items: [labels.reloadAPP(), labels.cancel()]
                });
                if (selection === 0 && current()) this.view.reloadElectron();
            }
        }
    }
    async installTapDevice() {
        const { platform } = this.dependencies;
        if (!platform.isWindows() || this.view.proxyBusy) return false;
        this.view.isTapManagementVisible = true;
        await this.view.refreshTapStatus();
    }
    /** @param {number} selection */
    async handleTapManagementAction(selection) {
        const current = this.dependencies.sessionFor(this.view).capture();
        const { getLanguage, cache, keys, platform, utilities } = this.dependencies;
        if (!platform.isWindows() || this.view.proxyBusy || ![0, 1, 2].includes(selection)) return false;
        const labels = getLanguage();
        return this.view.homeOperations.runProxyOperation("tap", async () => {
            if (!current()) return false;
            try {
                if (selection === 2) {
                    const saved = cache.get(keys.TAP_INFO);
                    const { ip, subnet, gateway } =
                        typeof saved === "object" && saved
                            ? /** @type {{ip?:unknown,subnet?:unknown,gateway?:unknown}} */ (saved)
                            : {};
                    try {
                        const result = await this.view.$input({
                            title: labels.deviceTAP(),
                            data: [
                                {
                                    name: labels.IPaddress(),
                                    key: "ip",
                                    placeholder: "10.0.0.1",
                                    value: ip ?? "",
                                    validate: (value) => (value === "" || isIPv4(value) ? "" : labels.ipv4Required())
                                },
                                {
                                    name: labels.subnetMask(),
                                    key: "subnet",
                                    placeholder: "255.255.255.0",
                                    value: subnet ?? "",
                                    validate: (value) => (value === "" || isIPv4(value) ? "" : labels.ipv4Required())
                                },
                                {
                                    name: labels.defaultGateway(),
                                    key: "gateway",
                                    placeholder: "10.0.0.0",
                                    value: gateway ?? "",
                                    validate: (value) => (value === "" || isIPv4(value) ? "" : labels.ipv4Required())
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
                    let setupError;
                    try {
                        if ((await this.view.homeOperations.setupTapDevice(selection === 0)) === false) {
                            throw new Error(
                                selection === 0 ? labels.notInstallTapDevice() : labels.notRemoveTapDevice()
                            );
                        }
                    } catch (error) {
                        setupError = error;
                    }
                    // A cancelled elevation can leave the driver installed after
                    // its owned process was stopped. Reapply the current policy.
                    const result = await this.view.homeOperations.refreshTapAfterSetup(
                        setupError ? undefined : selection === 0
                    );
                    if (setupError) throw setupError;
                    if (!result.success && result.message) throw new Error(result.message);
                    utilities.notify(
                        labels.success(),
                        selection === 0 ? labels.tapDeviceInstalled() : labels.tapDeviceRemoved(),
                        true
                    );
                }
                return true;
            } finally {
                await this.view.refreshTapStatus();
            }
        });
    }
}
module.exports = { GeneralNetworkActions };
