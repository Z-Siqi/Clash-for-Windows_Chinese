// @ts-check
"use strict";

/** @typedef {(() => unknown) & {cancel?: () => void}} DeferredNetworkAction */
/** @typedef {{ssidStrategyText?: string, isUsingResetDNSServers?: boolean, resetDNSServers?: string[]}} NetworkSettings */
/**
 * @typedef {object} NetworkDependencies
 * @property {{read: () => {busy: boolean, serviceBusy: boolean, dnsChanged: boolean, userDns: string[] |
 * null, proxyOn: boolean, detectedInterface: string, settings: NetworkSettings}, matched: (ssid: string)
 * => void, mixin: (value: boolean) => void, tun: (value: boolean) => void, proxy: (value: boolean) =>
 * void, interface: (value: string) => void}} state
 * @property {{interfaces: () => Promise<Array<{SSID: string}> | null>, detectInterface: () => Promise<string|null>, proxy: (enabled: boolean) => Promise<boolean>, dns: (addresses: string[]) => Promise<unknown>}} native
 * @property {{parse: (source?: string) => Record<string, import("./ssid-strategy-policy").SsidOptions>, defaults: () => {mixin: boolean, tun: boolean, system: boolean}}} strategy
 * @property {{isMac: () => boolean, debounce: (action: () => Promise<unknown>, milliseconds: number) => DeferredNetworkAction}} platform
 * @property {(operation: "ssid" | "dns" | "proxy" | "interface") => void} reportFailure
 */

class HomeNetworkController {
    /** @param {NetworkDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
        this.closed = false;
        this.ssidRevision = 0;
        this.interfaceRevision = 0;
        this.deferredProxy = dependencies.platform.debounce(() => this.resetProxy(), 500);
    }
    /** @param {number} revision */
    currentSsid(revision) {
        return !this.closed && revision === this.ssidRevision && !this.dependencies.state.read().busy;
    }
    async ssid() {
        const { state, native, strategy, reportFailure } = this.dependencies;
        if (this.closed || state.read().busy) return;
        const revision = ++this.ssidRevision;
        try {
            state.matched("");
            const strategies = strategy.parse(state.read().settings.ssidStrategyText);
            // A desktop without Wi-Fi may reject the WLAN query. Saved global
            // preferences do not depend on that query when no SSID is configured.
            const connections = Object.keys(strategies).length ? (await native.interfaces()) || [] : [];
            if (!this.currentSsid(revision)) return;
            const matched = connections.find((connection) => Object.hasOwn(strategies, connection.SSID));
            const options = matched ? strategies[matched.SSID] : strategy.defaults();
            if (matched) state.matched(matched.SSID);
            if (typeof options.mixin === "boolean") state.mixin(options.mixin);
            if (typeof options.tun === "boolean") state.tun(options.tun);
            if (typeof options.system === "boolean") {
                const applied = await native.proxy(options.system);
                if (applied && this.currentSsid(revision)) state.proxy(options.system);
            }
        } catch (_error) {
            if (!this.closed) reportFailure("ssid");
        }
    }
    async detectInterface() {
        if (this.closed) return;
        const revision = ++this.interfaceRevision;
        let interfaceName;
        try {
            interfaceName = await this.dependencies.native.detectInterface();
        } catch (_unavailable) {
            // Route discovery can fail during login. The profile policy checks
            // whether this core actually requires an explicit interface.
            if (!this.closed && revision === this.interfaceRevision) this.dependencies.reportFailure("interface");
            return;
        }
        if (this.closed || revision !== this.interfaceRevision) return;
        if (interfaceName && interfaceName !== this.dependencies.state.read().detectedInterface)
            this.dependencies.state.interface(interfaceName);
    }
    async resetDns() {
        const { state, native, platform, reportFailure } = this.dependencies;
        if (this.closed || !state.read().dnsChanged || !platform.isMac()) return;
        try {
            const { settings, userDns } = state.read();
            if (settings.isUsingResetDNSServers) await native.dns(settings.resetDNSServers || []);
            else if (userDns !== null) await native.dns(userDns);
        } catch (_error) {
            if (!this.closed) reportFailure("dns");
        }
    }
    requestProxyReset() {
        if (!this.closed) return this.deferredProxy();
    }
    async resetProxy() {
        const { state, native, reportFailure } = this.dependencies;
        if (this.closed || state.read().serviceBusy || !state.read().proxyOn) return;
        try {
            await native.proxy(true);
        } catch (_error) {
            if (!this.closed) reportFailure("proxy");
        }
    }
    dispose() {
        this.closed = true;
        this.deferredProxy.cancel?.();
    }
}

module.exports = { HomeNetworkController };
