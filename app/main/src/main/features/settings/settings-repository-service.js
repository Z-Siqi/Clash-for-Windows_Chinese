// @ts-check
"use strict";

/** @typedef {{loadAsync:(home:string,onLanguage?:(language:unknown)=>void)=>Promise<unknown>,saveAsync:(home:string,settings:unknown)=>Promise<void>}} SettingsRepository */
/** @typedef {{fs:typeof import("node:fs"),path:typeof import("node:path"),platform:NodeJS.Platform,allowedHomes:string[],repository:SettingsRepository}} SettingsServiceDependencies */

/** Owns the settings data-directory boundary and asynchronous repository operations. */
class SettingsRepositoryService {
    /** @param {SettingsServiceDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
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
    /** @param {string} operation @param {{home?:unknown,settings?:unknown}} request */
    async execute(operation, request) {
        if (operation !== "settings-load" && operation !== "settings-save")
            throw Error("Unsupported settings repository operation");
        const home = await this.requireHome(request.home);
        if (operation === "settings-load") {
            /** @type {unknown} */
            let language;
            const settings = await this.dependencies.repository.loadAsync(home, (value) => {
                language = value;
            });
            return { settings, language };
        }
        if (!request.settings || typeof request.settings !== "object" || Array.isArray(request.settings))
            throw Error("Invalid settings object");
        await this.dependencies.repository.saveAsync(home, request.settings);
        return undefined;
    }
}
module.exports = { SettingsRepositoryService };
