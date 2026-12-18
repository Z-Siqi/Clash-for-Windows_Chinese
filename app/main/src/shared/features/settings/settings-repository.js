// @ts-check
"use strict";

const { writeAtomicAsync } = require("../../core/storage/atomic-file");
const { SettingsFile } = require("./load-settings");

class SettingsRepository {
    #dependencies;
    #file;
    /** @type {Map<string, Promise<void>>} */
    #pending = new Map();
    /** @param {import("./load-settings").SettingsFileDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
        this.#file = new SettingsFile(dependencies);
    }

    /** @param {string} clashPath @param {import("./load-settings").ProfileLanguageObserver} [onProfileLanguage] */
    async loadAsync(clashPath, onProfileLanguage) {
        await this.#pending.get(this.#dependencies.path.resolve(clashPath));
        return this.#file.loadAsync(clashPath, onProfileLanguage);
    }

    /** @param {string} clashPath @param {unknown} settings */
    async saveAsync(clashPath, settings) {
        if (!clashPath) throw new Error("CFW data directory is not initialized");
        const { fs, path, yaml } = this.#dependencies;
        // Snapshot before queueing so a later caller edit cannot change this write.
        const content = yaml.stringify(settings);
        const directory = path.resolve(clashPath);
        const previous = this.#pending.get(directory) || Promise.resolve();
        const task = previous.then(() =>
            writeAtomicAsync({
                fs,
                path,
                file: path.join(directory, "cfw-settings.yaml"),
                content
            })
        );
        const settled = task.catch(() => {
            // A failed write leaves the previous file intact and permits a retry.
        });
        this.#pending.set(directory, settled);
        try {
            await task;
        } finally {
            if (this.#pending.get(directory) === settled) this.#pending.delete(directory);
        }
    }
}

/** @param {import("./load-settings").SettingsFileDependencies} dependencies */
function createSettingsRepository(dependencies) {
    return new SettingsRepository(dependencies);
}

module.exports = { SettingsRepository, createSettingsRepository };
