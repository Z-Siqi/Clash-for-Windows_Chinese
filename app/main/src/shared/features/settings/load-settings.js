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

    /** @param {string} content @param {ProfileLanguageObserver} [onProfileLanguage] */
    #decode(content, onProfileLanguage) {
        /** @type {Record<string, unknown>} */
        let settings = {};
        try {
            /** @type {unknown} */
            const value = this.#dependencies.yaml.parse(content);
            if (value !== null && typeof value === "object" && !Array.isArray(value))
                settings = /** @type {Record<string, unknown>} */ (value);
        } catch (_error) {
            /* Invalid or incomplete settings retain the established defaults. */
        }
        if (settings.language != null) onProfileLanguage?.(settings.language);
        return mergeSettings(settings);
    }

    /** @param {string} clashPath @param {ProfileLanguageObserver} [onProfileLanguage] */
    async loadAsync(clashPath, onProfileLanguage) {
        let content = "";
        try {
            content = await this.#dependencies.fs.promises.readFile(
                this.#dependencies.path.join(clashPath, "cfw-settings.yaml"),
                "utf8"
            );
        } catch (_error) {
            /* Missing or unreadable settings retain the established defaults. */
        }
        return this.#decode(content, onProfileLanguage);
    }
}

module.exports = { SettingsFile };
