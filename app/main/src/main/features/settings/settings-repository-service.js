// @ts-check
"use strict";

const { logRetentionDays } = require("../../../shared/core/storage/log-retention");

/** @typedef {import("../../../shared/features/settings/settings-repository").SettingsRepository} SettingsRepository */
/** @typedef {{fs:typeof import("node:fs"),path:typeof import("node:path"),platform:NodeJS.Platform,allowedHomes:string[],repository:SettingsRepository,onLogRetention?:(home:string,days:number)=>void}} SettingsServiceDependencies */

/** Owns the settings data-directory boundary and asynchronous repository operations. */
class SettingsRepositoryService {
    /** @type {{home:string, servers?:string[]}|undefined} */
    #dnsReset;
    /** @param {SettingsServiceDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
    }
    // A failed replacement page cannot supply the previous page's reset
    // choice. Never adopt a fresh external edit as an instruction to set DNS.
    /** @param {string} home @param {Record<string, unknown>} settings */
    #rememberDnsReset(home, settings) {
        if (this.dependencies.platform !== "darwin") return;
        const { isUsingResetDNSServers: custom, resetDNSServers: servers } = settings;
        this.#dnsReset = undefined;
        if (custom === undefined || custom === false) this.#dnsReset = { home };
        else if (
            custom === true &&
            Array.isArray(servers) &&
            servers.length <= 16 &&
            Array.from(servers).every((server) => typeof server === "string" && require("node:net").isIP(server))
        )
            this.#dnsReset = { home, servers: [...servers] };
    }
    /** @param {string} home */
    dnsResetForExit(home) {
        // Null means unknown. Undefined restores the original settings and
        // an explicit empty array asks the helper for automatic DNS.
        return this.#dnsReset?.home === home ? this.#dnsReset.servers : null;
    }
    /** @param {string} value */
    normalize(value) {
        return this.dependencies.platform === "win32" ? value.toLowerCase() : value;
    }
    /** @param {unknown} value */
    async requireHome(value) {
        const { fs, path, allowedHomes } = this.dependencies;
        if (
            typeof value !== "string" ||
            !allowedHomes.some((home) => this.normalize(path.resolve(home)) === this.normalize(path.resolve(value)))
        )
            throw Error("Unsupported application data directory");
        const home = await fs.promises.realpath(value);
        const file = path.join(home, "cfw-settings.yaml");
        try {
            const resolved = await fs.promises.realpath(file);
            if (this.normalize(path.dirname(resolved)) !== this.normalize(home))
                throw Error("Settings file escapes its data directory");
        } catch (error) {
            if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
        }
        return home;
    }
    /** @param {string} operation @param {{home?:unknown,settings?:unknown,requireReadable?:unknown,createOnly?:unknown}} request @param {()=>import("../../../shared/features/settings/settings-repository").CreationScope} observe */
    async execute(operation, request, observe) {
        if (operation !== "settings-load" && operation !== "settings-save")
            throw Error("Unsupported settings repository operation");
        const home = await this.requireHome(request.home);
        if (operation === "settings-load") {
            const { requireReadable } = request;
            if (requireReadable !== undefined && typeof requireReadable !== "boolean")
                throw Error("Invalid settings read condition");
            /** @type {unknown} */
            let language;
            let fallback = false;
            const settings = await this.dependencies.repository.loadAsync(
                home,
                (value) => {
                    language = value;
                },
                requireReadable,
                observe,
                () => {
                    fallback = true;
                }
            );
            this.#rememberDnsReset(home, settings);
            // Never shorten retention on a recovery read or on defaults
            // returned for a damaged or temporarily unreadable preferences file.
            if (!requireReadable && !fallback)
                this.dependencies.onLogRetention?.(home, logRetentionDays(settings.logRetentionDays));
            return { settings, language };
        }
        if (!request.settings || typeof request.settings !== "object" || Array.isArray(request.settings))
            throw Error("Invalid settings object");
        const { createOnly } = request;
        if (createOnly !== undefined && typeof createOnly !== "boolean")
            throw Error("Invalid settings write condition");
        const settings = /** @type {Record<string,unknown>} */ (request.settings);
        const days = logRetentionDays(settings.logRetentionDays);
        await this.dependencies.repository.saveAsync(home, settings, createOnly);
        this.#rememberDnsReset(home, settings);
        this.dependencies.onLogRetention?.(home, days);
        return undefined;
    }
}
module.exports = { SettingsRepositoryService };
