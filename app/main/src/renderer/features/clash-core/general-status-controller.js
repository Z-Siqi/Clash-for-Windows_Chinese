// @ts-check
"use strict";
const { normalizeCoreVersion } = require("../../../shared/features/clash-core/core-api-compat");
/**
 * @typedef {{
 *     clashPath?: string;
 *     filesPath?: string;
 *     settings?: { proxyCore?: unknown };
 *     clashStatus?: unknown;
 *     isLocalMode?: boolean;
 *     homeState?: { coreStatusPending?: boolean; coreRestorePending?: boolean; coreRunRevision?: number };
 *     tunReportTarget?: object | null;
 *     reportedTun?: boolean | null;
 *     serviceChecking?: boolean;
 *     tapChecking?: boolean;
 *     firewallChecking?: boolean;
 *     confData?: Record<string, unknown>;
 *     tapInstalled?: boolean | null;
 *     serviceNeedUpdate?: boolean;
 *     serviceDetails?: Record<string, unknown>;
 *     clashCoreVersion?: string;
 *     geoipUpdateTime?: string;
 *     clashApi: {
 *         isReady: () => boolean;
 *         getConfig: () => Promise<{ status: number; data?: Record<string, unknown> }>;
 *         getVersion: () => Promise<{ status: number; data?: unknown }>;
 *     };
 *     setIsFirewallRuleExist: (value: { isExist: boolean }) => void;
 * } & Record<string, unknown>} GeneralStatusView
 */
/**
 * @typedef {{
 *     platform: { isWindows: () => boolean };
 *     connectedStatus: unknown;
 *     getTapInstalled: () => Promise<boolean | null | undefined>;
 *     service: {
 *         needUpdate: () => boolean | Promise<boolean>;
 *         inspect?: () => Promise<Record<string, unknown>>;
 *         coreState?: () => Promise<Record<string, unknown>>;
 *     };
 *     firewall: { status: () => Promise<boolean> };
 *     coreConfigRepository: { metadata: (home: string) => Promise<{ geoipModifiedAt: number }> };
 *     moment: (value: number) => { format: (pattern: string) => string };
 *     reportFailure?: (code: string) => void;
 * }} GeneralStatusDependencies
 */

/** Owns status generations for one cached General page and its selected core. */
class GeneralStatusController {
    #retired = false;
    #epoch = 0;
    #requests = { tap: 0, tun: 0, service: 0, firewall: 0, core: 0, configuration: 0 };
    /** @param {GeneralStatusView} view @param {GeneralStatusDependencies} dependencies */
    constructor(view, dependencies) {
        this.view = view;
        this.dependencies = dependencies;
    }
    // The explicit key union keeps request admission local to these observations.
    /** @param {'tap'|'tun'|'service'|'firewall'|'core'|'configuration'} kind */
    #request(kind) {
        const request = ++this.#requests[kind],
            epoch = this.#epoch;
        return () => !this.#retired && epoch === this.#epoch && request === this.#requests[kind];
    }
    resume() {
        this.#retired = false;
    }
    retire() {
        this.#retired = true;
        this.#epoch++;
        this.view.reportedTun = null;
    }
    // PUT accepts a configuration even when the core cannot open the TUN device.
    // Reuse General's normal GET on entry and read only the report after a profile change.
    async #readConfig() {
        const { view } = this,
            current = this.#request("tun"),
            target = view.tunReportTarget,
            home = view.clashPath,
            core = view.settings?.proxyCore,
            revision = view.homeState?.coreRunRevision;
        view.reportedTun = null;
        const response = await view.clashApi.getConfig();
        const tun = response.data?.tun;
        if (
            current() &&
            target &&
            target === view.tunReportTarget &&
            home === view.clashPath &&
            core === view.settings?.proxyCore &&
            revision === view.homeState?.coreRunRevision &&
            response.status === 200 &&
            tun &&
            typeof tun === "object" &&
            "enable" in tun &&
            typeof tun.enable === "boolean"
        )
            view.reportedTun = tun.enable;
        return response;
    }
    async refreshTunStatus() {
        if (this.#retired || !this.view.tunReportTarget || !this.view.clashApi.isReady()) {
            this.view.reportedTun = null;
            return;
        }
        try {
            await this.#readConfig();
        } catch (_unavailable) {
            // No report is different from an explicit false. Never publish request details.
        }
    }
    async refreshTapStatus() {
        if (this.#retired) return;
        const current = this.#request("tap"),
            home = this.view.clashPath;
        if (!this.dependencies.platform.isWindows() || !home) return;
        // Cached views keep their last observation during background revalidation.
        this.view.tapChecking ??= this.view.tapInstalled == null;
        try {
            const installed = await this.dependencies.getTapInstalled();
            if (current() && home === this.view.clashPath && (installed === true || installed === false))
                this.view.tapInstalled = installed;
        } catch (_unavailable) {
            /* Keep the last confirmed native observation. */
        } finally {
            if (current() && home === this.view.clashPath) this.view.tapChecking = false;
        }
    }
    async refreshServiceStatus() {
        if (this.#retired) return;
        const current = this.#request("service"),
            home = this.view.clashPath,
            { service } = this.dependencies;
        // An installed helper can report no managed process until startup
        // commits its launch. Only inspect the settled run.
        if (!home || this.view.homeState?.coreRestorePending) return;
        this.view.serviceChecking ??= true;
        try {
            await this.inspectService(current, home, service);
        } finally {
            if (current() && home === this.view.clashPath) this.view.serviceChecking = false;
        }
    }
    /** @param {()=>boolean} current @param {string} home @param {GeneralStatusDependencies["service"]} service */
    async inspectService(current, home, service) {
        try {
            const needUpdate = await service.needUpdate();
            if (current() && home === this.view.clashPath) this.view.serviceNeedUpdate = needUpdate;
        } catch (_unavailable) {
            /* A failed probe cannot replace confirmed service state. */
        }
        if (!current() || home !== this.view.clashPath || !service.inspect) return;
        try {
            const [helper, core] = await Promise.all([service.inspect(), service.coreState?.()]);
            if (!current() || home !== this.view.clashPath) return;
            this.view.serviceDetails = {
                ...helper,
                managed: core?.managed === true || (!this.view.isLocalMode && helper.managed === true),
                local: core?.local === true,
                reason: core?.reason || helper.reason || ""
            };
        } catch (_unavailable) {
            /* Retain the last confirmed helper/core observations. */
        }
    }
    async refreshFirewallStatus() {
        if (
            this.#retired ||
            this.view.homeState?.coreRestorePending ||
            !this.dependencies.platform.isWindows() ||
            !this.view.clashPath ||
            !this.view.filesPath
        )
            return;
        const current = this.#request("firewall"),
            core = this.view.settings?.proxyCore,
            home = this.view.clashPath,
            files = this.view.filesPath;
        this.view.firewallChecking ??= true;
        try {
            const exists = await this.dependencies.firewall.status();
            if (
                current() &&
                core === this.view.settings?.proxyCore &&
                home === this.view.clashPath &&
                files === this.view.filesPath
            )
                this.view.setIsFirewallRuleExist({ isExist: exists });
        } catch (_unavailable) {
            /* A retired IPC transport cannot replace confirmed firewall state. */
        } finally {
            if (current()) this.view.firewallChecking = false;
        }
    }
    invalidateCoreVersion() {
        this.#requests.core++;
        this.view.clashCoreVersion = "";
    }
    async fetchCoreVersion() {
        const { view, dependencies } = this;
        if (this.#retired || !view.clashApi.isReady() || view.clashStatus !== dependencies.connectedStatus) return;
        const current = this.#request("core"),
            core = view.settings?.proxyCore;
        const response = await view.clashApi.getVersion();
        if (
            current() &&
            core === view.settings?.proxyCore &&
            view.clashStatus === dependencies.connectedStatus &&
            response.status === 200
        )
            view.clashCoreVersion = normalizeCoreVersion(
                response.data ?? {},
                typeof core === "string" ? core : undefined
            );
    }
    async setupComponent() {
        if (this.#retired) return;
        const { view, dependencies } = this,
            current = this.#request("configuration");
        void this.refreshTapStatus();
        if (view.homeState?.coreStatusPending || view.clashStatus !== dependencies.connectedStatus) {
            for (const [field, key] of [
                ["port", "mixed-port"],
                ["isAllowLan", "allow-lan"],
                ["bindAddress", "bind-address"],
                ["logLevel", "log-level"],
                ["isIPV6", "ipv6"]
            ])
                if (Object.hasOwn(view.confData || {}, key)) view[field] = view.confData?.[key];
        }
        if (
            view.homeState?.coreStatusPending ||
            !view.clashApi.isReady() ||
            view.clashStatus !== dependencies.connectedStatus
        )
            return;
        const home = view.clashPath,
            core = view.settings?.proxyCore;
        const accepted = () =>
            current() &&
            home === view.clashPath &&
            core === view.settings?.proxyCore &&
            !view.homeState?.coreStatusPending &&
            view.clashStatus === dependencies.connectedStatus;
        try {
            const [{ status, data }] = await Promise.all([this.#readConfig(), this.fetchCoreVersion()]);
            if (status !== 200 || !data || !accepted()) return;
            view.port = data["mixed-port"];
            view.isAllowLan = data["allow-lan"];
            view.bindAddress = data["bind-address"];
            view.logLevel = data["log-level"];
            view.isIPV6 = data.ipv6;
            if (!home) return;
            const metadata = await dependencies.coreConfigRepository.metadata(home);
            if (accepted())
                view.geoipUpdateTime = dependencies.moment(metadata.geoipModifiedAt).format("YYYY-MM-DD HH:mm");
        } catch (_unavailable) {
            // Native/HTTP error objects can include authenticated request details.
            if (current()) (dependencies.reportFailure || console.error)("CFW_GENERAL_STATUS_UNAVAILABLE");
        }
    }
}
module.exports = { GeneralStatusController };
