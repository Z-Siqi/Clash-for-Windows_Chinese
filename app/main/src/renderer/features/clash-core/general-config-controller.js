// @ts-check
"use strict";
const { Delay } = require("../../../shared/core/time/delay");
const { setManualMixedPort, saveManualMixedPort } = require("../../../shared/core/network/manual-mixed-port");
const { readActiveMixedPort } = require("../../../shared/core/network/mixed-port-recovery");
/**
 * @typedef {{
 *     clashPath: string;
 *     confData: Record<string, unknown>;
 *     proxyBusy?: boolean;
 *     isAllowLan?: boolean;
 *     isIPV6?: boolean;
 *     allowLanLoading?: boolean;
 *     ipv6Loading?: boolean;
 *     port?: number;
 *     logLevel?: string;
 *     bindAddress?: string;
 *     isFetchingFirewallRule?: boolean;
 *     autoLaunch?: boolean;
 *     autoLaunchLoading?: boolean;
 *     autoLaunchPending?: boolean;
 *     clashApi: {
 *         patchConfig: (value: Record<string, unknown>) => Promise<{ status: number }>;
 *         getConfig: (options?: object) => Promise<{ status: number; data: Record<string, unknown> }>;
 *     };
 *     setConfData: (value: { data: Record<string, unknown> }) => void;
 *     patchSettings: (value: { obj: Record<string, unknown> }) => Promise<unknown>;
 *     setIsFirewallRuleExist: (value: { isExist: boolean }) => void;
 *     $setAutoLaunch: (enabled: boolean) => Promise<unknown>;
 *     homeOperations: {
 *         runProxyOperation: (
 *             operation: string,
 *             task: () => Promise<unknown>,
 *             target?: unknown,
 *         ) => Promise<unknown>;
 *     };
 * }} GeneralConfigView
 */
/**
 * @typedef {{
 *     path: { join: (...parts: string[]) => string };
 *     updateYaml: (
 *         file: string,
 *         key: "allow-lan" | "ipv6" | "bind-address" | "mixed-port" | "log-level",
 *         value: unknown,
 *         expectedMixedPort?: number | "missing",
 *     ) => Promise<unknown>;
 *     checkMixedPort: (port: number) => Promise<boolean | null>;
 *     readMixedPort: (home: string) => Promise<unknown>;
 *     schedule?: (callback: () => void, delay: number) => unknown;
 *     firewall: {
 *         status: () => Promise<boolean>;
 *         add: () => Promise<unknown>;
 *         remove: () => Promise<unknown>;
 *     };
 *     cache: { put: (key: string, value: unknown) => unknown };
 *     autoLaunchKey: string;
 *     reportAutoLaunchFailure: () => Promise<unknown>;
 * }} GeneralConfigDependencies
 */

/** Owns durable General edits and the admission state of their native operations. */
class GeneralConfigController {
    /** @type {Set<string>} */ #toggles = new Set();
    #firewallPending = false;
    #autoLaunchPending = false;
    #clock;
    /** @param {GeneralConfigView} view @param {GeneralConfigDependencies} dependencies */
    constructor(view, dependencies) {
        this.view = view;
        this.dependencies = dependencies;
        this.#clock = new Delay(dependencies.schedule);
    }
    toggleAllowLan() {
        return this.#toggleBoolean("isAllowLan", "allow-lan", "allowLanLoading");
    }
    toggleIPv6() {
        return this.#toggleBoolean("isIPV6", "ipv6", "ipv6Loading");
    }
    /** @param {'isAllowLan'|'isIPV6'} field @param {'allow-lan'|'ipv6'} key @param {'allowLanLoading'|'ipv6Loading'} pending */
    async #toggleBoolean(field, key, pending) {
        const view = this.view;
        if (view[pending] || view.proxyBusy || this.#toggles.has(key)) return;
        this.#toggles.add(key);
        view[pending] = true;
        try {
            return await view.homeOperations.runProxyOperation(
                key,
                async () => {
                    const next = !view[field],
                        response = await view.clashApi.patchConfig({ [key]: next });
                    if (response.status !== 204)
                        throw Error(`Could not apply ${key === "ipv6" ? "IPv6" : "Allow LAN"} (${response.status})`);
                    view[field] = next;
                    await this.dependencies.updateYaml(
                        this.dependencies.path.join(view.clashPath, "config.yaml"),
                        key,
                        next
                    );
                    view.setConfData({ data: { ...view.confData, [key]: next } });
                },
                !view[field]
            );
        } finally {
            this.#toggles.delete(key);
            view[pending] = false;
        }
    }
    /** @param {number} port */
    async changeMixedPort(port) {
        const { view, dependencies } = this;
        try {
            await setManualMixedPort({
                clashApi: view.clashApi,
                port,
                checkAvailable: dependencies.checkMixedPort,
                sleep: (/** @type {number} */ delay) => this.#clock.sleep(delay),
                persist: (/** @type {number} */ value) => this.#persistManualPort(value)
            });
            // Publishing confData can also reconfigure the system proxy.
            // Keep the saved startup choice if the live listener has moved.
            const beforeRead = view.port;
            const actual = await readActiveMixedPort(view.clashApi);
            if ((view.port !== beforeRead && view.port !== port) || actual !== port) {
                if (view.port === beforeRead) view.port = actual ?? -1;
                throw Object.assign(Error("verify"), { reason: "verify" });
            }
            view.port = port;
            view.setConfData({ data: { ...view.confData, "mixed-port": port } });
        } catch (error) {
            if (error && typeof error === "object" && "actualPort" in error && typeof error.actualPort === "number")
                view.port = error.actualPort;
            throw error;
        }
    }
    /** @param {number} port */
    async #persistManualPort(port) {
        const { view, dependencies } = this;
        const home = view.clashPath,
            file = dependencies.path.join(home, "config.yaml");
        await saveManualMixedPort({
            port,
            write: (value, expected) => dependencies.updateYaml(file, "mixed-port", value, expected),
            read: () => dependencies.readMixedPort(home),
            fix: () => view.patchSettings({ obj: { randomMixedPort: false } })
        });
    }
    /** @param {string} level */
    async changeLogLevel(level) {
        if (!["silent", "error", "warning", "info", "debug"].includes(level)) return false;
        if ((await this.view.clashApi.patchConfig({ "log-level": level })).status !== 204) return false;
        this.view.logLevel = level;
        await this.dependencies.updateYaml(
            this.dependencies.path.join(this.view.clashPath, "config.yaml"),
            "log-level",
            level
        );
        this.view.setConfData({ data: { ...this.view.confData, "log-level": level } });
        return true;
    }
    /** @param {string} address */
    async changeBindAddress(address) {
        if (!address || (await this.view.clashApi.patchConfig({ "bind-address": address })).status !== 204)
            return false;
        this.view.bindAddress = address;
        await this.dependencies.updateYaml(
            this.dependencies.path.join(this.view.clashPath, "config.yaml"),
            "bind-address",
            address
        );
        this.view.setConfData({ data: { ...this.view.confData, "bind-address": address } });
        return true;
    }
    async toggleFirewall() {
        if (this.#firewallPending || this.view.isFetchingFirewallRule || this.view.proxyBusy) return;
        this.#firewallPending = true;
        this.view.isFetchingFirewallRule = true;
        try {
            try {
                if (await this.dependencies.firewall.status()) await this.dependencies.firewall.remove();
                else await this.dependencies.firewall.add();
            } catch (_cancelled) {
                /* Elevation cancellation is reconciled with actual status. */
            }
            this.view.setIsFirewallRuleExist({ isExist: await this.dependencies.firewall.status() });
        } finally {
            this.#firewallPending = false;
            this.view.isFetchingFirewallRule = false;
        }
    }
    async toggleAutoLaunch() {
        if (this.#autoLaunchPending || this.view.autoLaunchLoading || this.view.autoLaunchPending) return;
        const next = !this.view.autoLaunch;
        this.#autoLaunchPending = true;
        this.view.autoLaunchLoading = true;
        this.view.autoLaunchPending = true;
        try {
            await this.view.$setAutoLaunch(next);
            this.view.autoLaunch = next;
            this.dependencies.cache.put(this.dependencies.autoLaunchKey, next);
            return true;
        } catch (_unavailable) {
            await this.dependencies.reportAutoLaunchFailure();
            return false;
        } finally {
            this.#autoLaunchPending = false;
            this.view.autoLaunchLoading = false;
            this.view.autoLaunchPending = false;
        }
    }
}
module.exports = { GeneralConfigController };
