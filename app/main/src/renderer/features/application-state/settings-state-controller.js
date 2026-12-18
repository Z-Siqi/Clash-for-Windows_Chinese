// @ts-check
"use strict";

/** @typedef {Record<string,unknown>} SettingsRecord */
/** @typedef {{clashPath:string,settings:SettingsRecord}} SettingsState */
/** @typedef {{state:SettingsState,commit:(name:string,payload:{obj:SettingsRecord})=>void}} SettingsContext */
/** @typedef {{loadAsync:(home:string,onLanguage?:(language:unknown)=>void)=>Promise<SettingsRecord>,saveAsync:(home:string,settings:SettingsRecord)=>Promise<void>}} SettingsRepository */
/** @typedef {{repository:SettingsRepository,clone:(value:SettingsRecord)=>SettingsRecord}} SettingsStateDependencies */

/** Serializes edits against confirmed state and publishes only durable snapshots. */
class SettingsStateController {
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
            try {
                let next;
                if (operation === "load")
                    next = await this.dependencies.repository.loadAsync(directory, payload.onLanguage);
                else {
                    next =
                        operation === "patch" ? { ...this.dependencies.clone(context.state.settings), ...edit } : edit;
                    await this.dependencies.repository.saveAsync(directory, next);
                }
                if (context.state.clashPath !== directory) return false;
                context.commit("SET_SETTINGS_OBJECT", { obj: next });
                this.failure = undefined;
                return true;
            } catch (_error) {
                // Filesystem/parser details may contain private preference contents.
                this.failure = Object.assign(Error("Settings could not be saved or loaded"), {
                    code: "CFW_SETTINGS_PERSIST_FAILED"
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
