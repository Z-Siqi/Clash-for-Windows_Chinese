// @ts-check
"use strict";

/** @typedef {Record<string,unknown>} SettingsRecord */
/** @typedef {{clashPath:string,settings:SettingsRecord}} SettingsState */
/** @typedef {{state:SettingsState,commit:(name:string,payload:{obj:SettingsRecord})=>void}} SettingsContext */
/** @typedef {{loadAsync:(home:string,onLanguage?:(language:unknown)=>void,requireReadable?:boolean)=>Promise<SettingsRecord>,saveAsync:(home:string,settings:SettingsRecord,createOnly?:boolean)=>Promise<void>}} SettingsRepository */
/** @typedef {{repository:SettingsRepository,clone:(value:SettingsRecord)=>SettingsRecord}} SettingsStateDependencies */

/** Serializes edits against confirmed state and publishes only durable snapshots. */
class SettingsStateController {
    /** @type {string|undefined} */
    #portRecoveryDirectory;
    /** @param {SettingsStateDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
        /** @type {Promise<void>} */
        this.queue = Promise.resolve();
        /** @type {Error|undefined} */
        this.failure = undefined;
    }
    /** @param {SettingsContext} context @param {"patch"|"replace"|"load"} operation @param {{obj?:SettingsRecord,onLanguage?:(language:unknown)=>void}} payload */
    run(context, operation, payload = {}) {
        const directory = context.state.clashPath;
        const edit = this.dependencies.clone(payload.obj || {});
        const task = this.queue.then(async () => {
            if (context.state.clashPath !== directory) return false;
            let unconfirmedPort = false;
            const recovering = this.#portRecoveryDirectory === directory;
            // Both manual-port paths submit just this flag. Reading it back
            // cannot confirm any other field in a larger edit or replacement.
            const canConfirmFixedPortByReadback =
                operation === "patch" && edit.randomMixedPort === false && Object.keys(edit).length === 1;
            try {
                let next, disk;
                let createOnly = false;
                if (operation === "load" || (recovering && operation === "patch")) {
                    unconfirmedPort = canConfirmFixedPortByReadback;
                    disk = await this.dependencies.repository
                        .loadAsync(directory, payload.onLanguage, recovering)
                        .catch((error) => {
                            if (recovering && error?.code === "CFW_SETTINGS_NOT_CREATED") {
                                createOnly = true;
                                return undefined;
                            }
                            throw error;
                        });
                    if (context.state.clashPath !== directory) return false;
                    if (!disk && !createOnly) throw Error("Missing settings response");
                }
                if (operation === "load") {
                    if (!disk) {
                        // No file was ever published. Keep the startup defaults
                        // and the creation condition until an explicit edit.
                        this.failure = undefined;
                        return true;
                    }
                    next = disk;
                } else {
                    next =
                        operation === "patch" ? { ...this.dependencies.clone(context.state.settings), ...edit } : edit;
                    // Preserve external edits without applying unrelated settings to this session.
                    const persisted = disk ? { ...disk, ...edit } : next;
                    try {
                        await this.dependencies.repository.saveAsync(directory, persisted, createOnly);
                        if (createOnly && context.state.clashPath === directory)
                            this.#portRecoveryDirectory = undefined;
                    } catch (error) {
                        // The fixed-port write can commit before IPC loses its
                        // reply. Resolve that single preference before another
                        // queued edit copies the previous random-start policy.
                        if (!canConfirmFixedPortByReadback) throw error;
                        if (context.state.clashPath !== directory) return false;
                        this.#portRecoveryDirectory = directory;
                        const saved = await this.dependencies.repository
                            .loadAsync(directory, undefined, true)
                            .catch(() => null);
                        if (context.state.clashPath !== directory) return false;
                        unconfirmedPort = typeof saved?.randomMixedPort !== "boolean";
                        if (saved?.randomMixedPort !== false) throw error;
                    }
                }
                if (context.state.clashPath !== directory) return false;
                if (operation !== "patch") this.#portRecoveryDirectory = undefined;
                context.commit("SET_SETTINGS_OBJECT", { obj: next });
                this.failure = undefined;
                return true;
            } catch (_error) {
                // Filesystem/parser details may contain private preference contents.
                this.failure = Object.assign(Error("Settings could not be saved or loaded"), {
                    code: "CFW_SETTINGS_PERSIST_FAILED",
                    ...(unconfirmedPort ? { reason: "unconfirmed" } : {})
                });
                throw this.failure;
            }
        });
        this.queue = task.then(
            () => undefined,
            () => undefined
        );
        return task;
    }
    async flush() {
        // Follow edits queued while a preceding write was settling.
        let observed;
        do {
            observed = this.queue;
            await observed;
        } while (observed !== this.queue);
        if (this.failure) throw this.failure;
    }
}
module.exports = { SettingsStateController };
