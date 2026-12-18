// @ts-check
"use strict";
const { DashboardDocumentLifetime } = require("../../core/native/dashboard-document-lifetime");
const { writeAtomicAsync } = require("../../../shared/core/storage/atomic-file");
/** @typedef {{sender:object,token:string,home:string,current:Record<string,unknown>,target:string,reset:boolean,file:string,previous:Buffer|null,release:()=>void,committed:boolean,retired:boolean}} PreparedRestart */
/**
 * @typedef {{activity:{freeze:()=>()=>void},settings:{loadAsync:(home:string)=>Promise<Record<string,unknown>>,
 * saveAsync:(home:string,settings:Record<string,unknown>)=>Promise<unknown>},fs:typeof import('node:fs'),
 * path:typeof import('node:path'),app:{relaunch:()=>unknown,quit:()=>unknown,isQuiting?:boolean},uuid:()=>string,
 * validateDirectory:(directory:string,options:{isDefault:boolean})=>unknown,
 * resolveHome?:(home:string)=>Promise<string>,stopWatchers:(sender:object)=>unknown,
 * schedule?:(action:()=>void)=>unknown,platform?:string}} RestartDependencies
 */

/** Owns the frozen preparation, durable settings transition and exact rollback. */
class ProfileDirectoryRestart {
    /** @type {WeakSet<object>} */ #observed = new WeakSet();
    /** @type {PreparedRestart|null} */ #prepared = null;
    /** @param {RestartDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
    }
    /** @param {string} value */
    #normalize(value) {
        return this.dependencies.platform === "win32" ? value.toLowerCase() : value;
    }
    /** @param {object} sender @param {string} token */
    #requireToken(sender, token) {
        const state = this.#prepared;
        if (!state || state.committed || state.retired || state.sender !== sender || state.token !== token)
            throw Error("Invalid profile restart request");
        return state;
    }
    /** @param {PreparedRestart} state */
    #assertCurrent(state) {
        if (this.#prepared !== state || state.retired) throw Error("Profile restart document was replaced");
    }
    /** @param {object} sender @param {string} home @param {string} directory @param {boolean} [reset] */
    async prepare(sender, home, directory, reset = false) {
        if (
            typeof directory !== "string" ||
            directory.length > 4096 ||
            directory.includes("\0") ||
            typeof reset !== "boolean"
        )
            throw Error("Invalid profile directory");
        const { activity, settings, fs, path, uuid, validateDirectory, resolveHome } = this.dependencies;
        const release = activity.freeze();
        /** @type {PreparedRestart} */
        const state = {
            sender,
            token: uuid(),
            home,
            current: {},
            target: "",
            reset,
            file: "",
            previous: null,
            release,
            committed: false,
            retired: false
        };
        this.#prepared = state;
        if (!this.#observed.has(sender)) {
            this.#observed.add(sender);
            new DashboardDocumentLifetime(sender, () => this.abandon(sender));
        }
        try {
            state.home = resolveHome ? await resolveHome(home) : home;
            this.#assertCurrent(state);
            state.current = await settings.loadAsync(state.home);
            this.#assertCurrent(state);
            state.target = directory.trim() ? path.resolve(directory.trim()) : "";
            const current =
                typeof state.current.profilePath === "string" && state.current.profilePath
                    ? path.resolve(state.current.profilePath)
                    : "";
            if (!reset && this.#normalize(current) === this.#normalize(state.target)) {
                this.#prepared = null;
                release();
                return { unchanged: true };
            }
            await validateDirectory(state.target || path.join(state.home, "profiles"), { isDefault: !state.target });
            this.#assertCurrent(state);
            state.file = path.join(state.home, "cfw-settings.yaml");
            try {
                state.previous = await fs.promises.readFile(state.file);
            } catch (error) {
                if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
            }
            this.#assertCurrent(state);
            return { token: state.token };
        } catch (error) {
            if (this.#prepared === state) this.#prepared = null;
            release();
            throw error;
        }
    }
    /** @param {object} sender @param {string} token */
    cancel(sender, token) {
        const state = this.#requireToken(sender, token);
        this.#prepared = null;
        state.release();
    }
    /** @param {object} sender */
    abandon(sender) {
        const state = this.#prepared;
        if (state?.sender !== sender) return;
        state.retired = true;
        if (!state.committed) {
            this.#prepared = null;
            state.release();
        }
    }
    /** @param {object} sender @param {string} token */
    async commit(sender, token) {
        const state = this.#requireToken(sender, token),
            { settings, fs, path, app, stopWatchers, schedule = setImmediate } = this.dependencies;
        state.committed = true;
        let saved = false;
        try {
            await settings.saveAsync(state.home, state.reset ? {} : { ...state.current, profilePath: state.target });
            saved = true;
            this.#assertCurrent(state);
            app.relaunch();
        } catch (error) {
            if (saved) {
                try {
                    if (state.previous !== null)
                        await writeAtomicAsync({ fs, path, file: state.file, content: state.previous });
                    else
                        await fs.promises.unlink(state.file).catch((error) => {
                            if (error.code !== "ENOENT") throw error;
                        });
                } catch (_rollbackFailed) {
                    throw Object.assign(Error("Previous settings could not be restored"), {
                        code: "CFW_PROFILE_DIRECTORY_ROLLBACK_FAILED"
                    });
                }
            }
            if (this.#prepared === state) this.#prepared = null;
            state.release();
            throw error;
        }
        try {
            await stopWatchers(sender);
        } catch (_closed) {
            /* Exit cleanup also closes watchers. */
        }
        // Hold the barrier until exit, including already queued blur/save events.
        schedule(() => {
            app.isQuiting = true;
            app.quit();
        });
        return { restarting: true };
    }
}
/** @param {RestartDependencies} dependencies */
function createProfileDirectoryRestart(dependencies) {
    return new ProfileDirectoryRestart({ ...dependencies, platform: dependencies.platform || process.platform });
}
module.exports = { createProfileDirectoryRestart, ProfileDirectoryRestart };
