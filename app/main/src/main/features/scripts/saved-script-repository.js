// @ts-check
"use strict";

const { readBoundedTextAsync } = require("../../core/storage/read-bounded-text");
/** @typedef {{fs:typeof import("node:fs"),path:typeof import("node:path"),yaml:Pick<typeof import("yaml"),"parse">,app:{getPath:(name:"home"|"exe")=>string},platform?:NodeJS.Platform}} SavedScriptDependencies */

class SavedScriptSettingsError extends Error {
    constructor() {
        super("Saved script settings could not be loaded");
        this.code = "CFW_SCRIPT_SETTINGS_INVALID";
    }
}

/** Reads execution settings only from approved data homes, with bounded async IO. */
class SavedScriptRepository {
    #dependencies;
    #homes;
    /** @param {SavedScriptDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
        const { app, path } = dependencies;
        this.#homes = [
            path.resolve(app.getPath("home"), ".config", "clash"),
            path.resolve(app.getPath("exe"), "..", "data")
        ];
    }
    /** @param {string} value */
    normalize(value) {
        return (this.#dependencies.platform || process.platform) === "win32" ? value.toLowerCase() : value;
    }
    /** @param {unknown} value */
    allows(value) {
        return (
            typeof value === "string" &&
            this.#homes.some((home) => this.normalize(home) === this.normalize(this.#dependencies.path.resolve(value)))
        );
    }
    /** @param {string} file @returns {Promise<string>} */
    canonical(file) {
        const { fs, platform = process.platform } = this.#dependencies;
        if (platform !== "win32") return fs.promises.realpath(file);
        // Keep the established Windows 8.3 spelling while moving native IO off-thread.
        return new Promise((resolve, reject) =>
            fs.realpath(file, (error, value) => (error ? reject(error) : resolve(value)))
        );
    }
    /** @param {string} requested @returns {Promise<{home:string,settings:Record<string,unknown>,exists:boolean}>} */
    async load(requested) {
        if (!this.allows(requested)) throw Error("Unsupported saved script home");
        const { fs, path, yaml } = this.#dependencies,
            home = await this.canonical(requested);
        let file;
        try {
            file = await this.canonical(path.join(home, "cfw-settings.yaml"));
        } catch (error) {
            if (error instanceof Error && "code" in error && error.code === "ENOENT")
                return { home, settings: {}, exists: false };
            throw error;
        }
        if (this.normalize(path.dirname(file)) !== this.normalize(home))
            throw Error("Saved script settings escape their home");
        try {
            const content = await readBoundedTextAsync({ fs, file });
            /** @type {unknown} */
            const value = yaml.parse(content);
            return {
                home,
                exists: true,
                settings:
                    value && typeof value === "object" && !Array.isArray(value)
                        ? /** @type {Record<string,unknown>} */ (value)
                        : {}
            };
        } catch (_error) {
            throw new SavedScriptSettingsError();
        }
    }
    /** @param {string} file */
    async readExplicitFile(file) {
        return readBoundedTextAsync({ fs: this.#dependencies.fs, file: await this.canonical(file) });
    }
    /** @param {string} directory @param {string} name */
    async logFile(directory, name) {
        const { path } = this.#dependencies,
            file = path.join(directory, name);
        try {
            const real = await this.canonical(file),
                folder = await this.canonical(directory);
            if (this.normalize(path.dirname(real)) !== this.normalize(folder))
                throw Error("User process log escapes its directory");
        } catch (error) {
            if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
        }
        return file;
    }
}
module.exports = { SavedScriptRepository, SavedScriptSettingsError };
