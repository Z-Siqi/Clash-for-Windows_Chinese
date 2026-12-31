// @ts-check
"use strict";

const { writeAtomicAsync } = require("../../core/storage/atomic-file");
const { SettingsFile } = require("./load-settings");

/** @typedef {{current:()=>boolean,dispose:()=>void,warnTemporary?:()=>void}} CreationScope */
/** @typedef {{dev:bigint,ino:bigint,retry?:"interrupted"|"confirmed",scope?:CreationScope,reload?:never}} InitialDirectory */
/** @typedef {{reload:"dashboard"|"direct",scope?:never}} ChangedTarget */
class SettingsRepository {
    #dependencies;
    #file;
    /** @type {Map<string, Promise<void>>} */
    #pending = new Map();
    // No entry means unobserved. A directory identity records first absence,
    // a reload marker requires a fresh read and null ends first-create
    // tracking for this directory. A later ENOENT cannot grant a protected retry.
    /** @type {Map<string, InitialDirectory|ChangedTarget|null>} */
    #creationState = new Map();
    /** @param {import("./load-settings").SettingsFileDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
        this.#file = new SettingsFile(dependencies);
    }

    /** @param {string} directory @param {ChangedTarget["reload"]} [reload] */
    #retireCreation(directory, reload) {
        this.#creationState.get(directory)?.scope?.dispose();
        this.#creationState.set(directory, reload ? { reload } : null);
    }

    // Return null for an existing entry (including a dangling link) and
    // undefined if neither absence nor a usable directory can be verified.
    /** @param {string} directory */
    async #directoryIfMissing(directory) {
        const { fs, path } = this.#dependencies;
        try {
            // readFile can also report ENOENT for a dangling link.
            await fs.promises.lstat(path.join(directory, "cfw-settings.yaml"));
            return null;
        } catch (error) {
            if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
                const info = await fs.promises.lstat(directory, { bigint: true }).catch(() => null);
                if (info?.isDirectory() && info.ino) return info;
            }
        }
    }
    /** @param {string} clashPath @param {import("./load-settings").ProfileLanguageObserver} [onProfileLanguage] @param {boolean} [requireReadable] @param {()=>CreationScope} [observe] @param {()=>void} [onFallback] */
    async loadAsync(clashPath, onProfileLanguage, requireReadable, observe, onFallback) {
        const directory = this.#dependencies.path.resolve(clashPath);
        await this.#pending.get(directory);
        const observed = this.#creationState.get(directory);
        // A core startup or download reads this same repository, but does
        // not update the settings object the dashboard is editing.
        const dashboard = !!observed?.scope || observed?.reload === "dashboard";
        const reload = !!observed && (!dashboard || !!observe);
        let absent = false,
            confirmed = false;
        try {
            const value = await this.#file.loadAsync(
                clashPath,
                onProfileLanguage,
                requireReadable || reload,
                async () => {
                    const info = await this.#directoryIfMissing(directory);
                    // Another reader can have established the same absence while we
                    // checked the file. Share that observation, never revive a retired one.
                    const initial = this.#creationState.get(directory);
                    if (initial === null || initial?.reload || (!initial && requireReadable)) return;
                    if (info === null) {
                        this.#retireCreation(directory, observe || initial?.scope ? "dashboard" : "direct");
                        return;
                    }
                    if (!info) return;
                    let candidate = initial || { dev: info.dev, ino: info.ino };
                    if (candidate.dev !== info.dev || candidate.ino !== info.ino) return;
                    if (requireReadable && observe && !candidate.scope) return;
                    // A full dashboard reload can precede the first edit. The new
                    // document observed absence itself, not the old retry permission.
                    if (observe && !requireReadable && candidate.scope?.current() === false) {
                        candidate.scope.dispose();
                        candidate = { dev: info.dev, ino: info.ino };
                    }
                    candidate.scope ??= observe?.();
                    this.#creationState.set(directory, candidate);
                    if (candidate.scope?.current() === false) {
                        this.#retireCreation(directory);
                        return;
                    }
                    absent = true;
                    if (requireReadable && initial?.retry) {
                        initial.retry = "confirmed";
                        throw Object.assign(Error("Preferences not created"), { code: "CFW_SETTINGS_NOT_CREATED" });
                    }
                    // A normal reload may still use defaults for a verified empty
                    // directory, never for an unreadable file that appeared there.
                    return !requireReadable;
                },
                onFallback
            );
            confirmed = reload;
            return value;
        } finally {
            if (!absent && this.#creationState.get(directory) === observed) {
                const pendingReload = dashboard ? "dashboard" : "direct";
                this.#retireCreation(directory, observed && !confirmed ? pendingReload : undefined);
            }
        }
    }

    /** @param {string} clashPath @param {unknown} settings @param {boolean} [createOnly] */
    async saveAsync(clashPath, settings, createOnly) {
        if (!clashPath) throw new Error("CFW data directory is not initialized");
        const { fs, path, yaml } = this.#dependencies;
        // Snapshot before queueing so a later caller edit cannot change this write.
        const content = yaml.stringify(settings);
        const directory = path.resolve(clashPath);
        const previous = this.#pending.get(directory) || Promise.resolve();
        const task = previous.then(async () => {
            const initial = this.#creationState.get(directory);
            if (initial?.reload || (createOnly && initial?.retry !== "confirmed"))
                throw Error("Cannot create preferences");
            const current = () => this.#creationState.get(directory) === initial && initial?.scope?.current() !== false;
            if (!current()) throw Error("Preferences request retired");
            let publishing = false;
            try {
                await writeAtomicAsync({
                    fs,
                    path,
                    file: path.join(directory, "cfw-settings.yaml"),
                    content,
                    createOnly,
                    onLinkedCleanupFailure: initial?.scope?.warnTemporary
                        ? () => {
                              if (current()) initial.scope?.warnTemporary?.();
                          }
                        : undefined,
                    verifyTarget: initial
                        ? async () => {
                              const info = await this.#directoryIfMissing(directory);
                              if (!info || info.dev !== initial.dev || info.ino !== initial.ino) {
                                  if (current())
                                      this.#retireCreation(directory, initial.scope ? "dashboard" : "direct");
                                  throw Error("Preferences target changed");
                              }
                          }
                        : undefined,
                    onPublishing: () => {
                        publishing = true;
                        if (!current()) throw Error("Preferences request retired");
                    },
                    onPublishRefused: () => {
                        publishing = false;
                    }
                });
                this.#retireCreation(directory);
            } catch (error) {
                if (this.#creationState.get(directory) !== initial) throw error;
                const replaced = error instanceof Error && "code" in error && error.code === "CFW_ATOMIC_TEMP_CHANGED";
                // A retry still needs a strict read proving the same directory is empty.
                if (initial && !publishing && !replaced && initial.scope?.current() !== false)
                    initial.retry = "interrupted";
                else this.#retireCreation(directory);
                throw error;
            }
        });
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
