// @ts-check
"use strict";

const { mergeSettings } = require("./settings-defaults");

/**
 * @typedef {{fs: typeof import("node:fs"), path: typeof import("node:path"), yaml: Pick<typeof import("yaml"), "parse" | "stringify">}} SettingsFileDependencies
 * @typedef {(language: unknown) => void} ProfileLanguageObserver
 */
class SettingsFile {
    #dependencies;
    /** @param {SettingsFileDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }

    /** @param {string} content @param {ProfileLanguageObserver} [onProfileLanguage] @param {boolean} [requireReadable] @param {()=>void} [onFallback] */
    #decode(content, onProfileLanguage, requireReadable, onFallback) {
        /** @type {Record<string, unknown> | undefined} */
        let settings;
        try {
            /** @type {unknown} */
            const value = this.#dependencies.yaml.parse(content);
            if (value !== null && typeof value === "object" && !Array.isArray(value))
                settings = /** @type {Record<string, unknown>} */ (value);
        } catch (_error) {
            /* Normal startup still tolerates an invalid or incomplete file. */
        }
        if (!settings && requireReadable) throw Error("Saved preferences are unavailable");
        if (!settings) onFallback?.();
        if (settings?.language != null) onProfileLanguage?.(settings.language);
        return mergeSettings(settings);
    }

    /** @param {string} clashPath @param {ProfileLanguageObserver} [onProfileLanguage] @param {boolean} [requireReadable] @param {()=>Promise<boolean|undefined>} [onMissing] @param {()=>void} [onFallback] */
    async loadAsync(clashPath, onProfileLanguage, requireReadable, onMissing, onFallback) {
        let content = "";
        try {
            content = await this.#dependencies.fs.promises.readFile(
                this.#dependencies.path.join(clashPath, "cfw-settings.yaml"),
                "utf8"
            );
        } catch (error) {
            if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
                if (await onMissing?.()) return mergeSettings();
            }
            if (requireReadable) throw Error("Saved preferences are unavailable");
            /* Missing or unreadable settings retain the established defaults. */
        }
        return this.#decode(content, onProfileLanguage, requireReadable, onFallback);
    }
}

module.exports = { SettingsFile };
