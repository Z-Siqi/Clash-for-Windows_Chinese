// @ts-check
"use strict";
const { registerQuitCleanup } = require("../../core/native/quit-cleanup");

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { SavedScriptRepository, SavedScriptSettingsError } = require("./saved-script-repository");
/** @typedef {import('../../core/native/authorized-ipc').MainIpcEvent} MainIpcEvent */
/** @typedef {{command:string,args:string[],options:Record<string,unknown>,log:boolean}} SavedProcess */
/**
 * @typedef {import('./saved-script-repository').SavedScriptDependencies & {getMainWindow:()=>{webContents:{mainFrame:unknown}}|null|undefined,
 * childProcess:Pick<typeof import("node:child_process"),"spawn">,
 * app:import('./saved-script-repository').SavedScriptDependencies["app"] & {once:(event:"will-quit",
 * callback:()=>void)=>unknown}}} UserProcessDependencies
 */

/** Interprets the persisted process list without accepting commands over IPC. */
class SavedProcessCatalog {
    /** @param {Pick<typeof import("yaml"),"parse">} yaml */
    constructor(yaml) {
        this.yaml = yaml;
    }
    /** @param {Record<string,unknown>} settings @returns {SavedProcess[]} */
    read(settings) {
        /** @type {unknown} */
        let document;
        try {
            const source = settings.childProcessText || "";
            if (typeof source !== "string") throw new SavedScriptSettingsError();
            document = this.yaml.parse(source);
        } catch (_error) {
            throw new SavedScriptSettingsError();
        }
        const processes =
            document && typeof document === "object" && "processes" in document ? document.processes || [] : [];
        if (!Array.isArray(processes) || processes.length > 32) throw Error("Invalid saved user process list");
        /** @type {SavedProcess[]} */
        const result = [];
        for (const candidate of /** @type {unknown[]} */ (processes)) {
            if (!candidate || typeof candidate !== "object" || Array.isArray(candidate)) continue;
            const value = /** @type {Record<string, unknown>} */ (candidate);
            if (typeof value.command !== "string" || !value.command) continue;
            const args = value.args || [];
            if (!Array.isArray(args) || !args.every((arg) => typeof arg === "string")) continue;
            const options =
                value.options && typeof value.options === "object" && !Array.isArray(value.options)
                    ? /** @type {Record<string, unknown>} */ (value.options)
                    : {};
            result.push({ command: value.command, args, options, log: Boolean(value.log) });
        }
        return result;
    }
}

/** Owns one startup attempt and only the children and output streams it launches. */
class UserProcessService {
    #dependencies;
    #repository;
    #catalog;
    /** @type {Set<import("node:child_process").ChildProcess>} */
    #owned = new Set();
    /** @type {Map<import("node:child_process").ChildProcess,Set<import("node:fs").WriteStream>>} */
    #outputs = new Map();
    #started = false;
    #closed = false;
    /** @type {Promise<number>|undefined} */
    #starting = undefined;
    /** @param {UserProcessDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
        this.#repository = new SavedScriptRepository(dependencies);
        this.#catalog = new SavedProcessCatalog(dependencies.yaml);
    }
    /** @param {MainIpcEvent} event @param {unknown} home */
    execute(event, home) {
        const owner = this.#dependencies.getMainWindow()?.webContents;
        if (!owner || event.sender !== owner || event.senderFrame !== owner.mainFrame)
            throw Error("Invalid user process sender");
        if (typeof home !== "string" || !this.#repository.allows(home)) throw Error("Unsupported user process home");
        if (this.#closed) throw Error("User process service is closed");
        if (this.#starting) return this.#starting;
        if (this.#started) return Promise.resolve(this.#owned.size);
        // Reserve before the first read so rapid renderer reloads share one launch.
        return (this.#starting ||= this.#start(home).finally(() => {
            this.#starting = undefined;
        }));
    }
    /** @param {string} home */
    async #start(home) {
        let processes;
        try {
            const saved = await this.#repository.load(home);
            if (!saved.exists) return 0;
            processes = this.#catalog.read(saved.settings);
        } catch (error) {
            if (error instanceof SavedScriptSettingsError) return 0;
            throw error;
        }
        if (this.#closed) return 0;
        this.#started = true;
        for (const config of processes) {
            if (this.#closed) break;
            try {
                const child = this.#dependencies.childProcess.spawn(config.command, config.args, {
                    ...config.options,
                    windowsHide: true
                });
                this.#owned.add(child);
                child.once("exit", () => this.#owned.delete(child));
                child.on("error", () => {
                    this.#owned.delete(child);
                    this.#endOutputs(child);
                });
                child.once("close", () => this.#endOutputs(child));
                if (config.log && typeof config.options.cwd === "string")
                    await this.#pipeLogs(child, config.options.cwd);
            } catch (_error) {
                /* One invalid persisted command must not prevent the other processes. */
            }
        }
        return this.#owned.size;
    }
    /** @param {import("node:child_process").ChildProcess} child @param {string} directory */
    async #pipeLogs(child, directory) {
        for (const { stream, name } of [
            { stream: child.stdout, name: "cfw-child-process-out.log" },
            { stream: child.stderr, name: "cfw-child-process-err.log" }
        ]) {
            if (!stream) continue;
            try {
                const file = await this.#repository.logFile(directory, name);
                if (this.#closed) return;
                const output = this.#dependencies.fs.createWriteStream(file, { flags: "a" });
                let outputs = this.#outputs.get(child);
                if (!outputs) {
                    outputs = new Set();
                    this.#outputs.set(child, outputs);
                }
                outputs.add(output);
                output.on("error", () => {
                    /* Detached process log failures cannot be returned after launch. */
                });
                output.once("close", () => {
                    outputs?.delete(output);
                    if (!outputs?.size) this.#outputs.delete(child);
                });
                stream.pipe(output);
            } catch (_error) {
                /* A redirected or unavailable log target cannot grant access elsewhere. */
            }
        }
    }
    /** @param {import("node:child_process").ChildProcess} child */
    #endOutputs(child) {
        for (const output of this.#outputs.get(child) || []) output.end();
    }
    close() {
        if (this.#closed) return;
        this.#closed = true;
        for (const child of this.#owned) {
            try {
                child.kill();
            } catch (_error) {
                /* An owned child may already have exited. */
            }
        }
        this.#owned.clear();
        for (const outputs of this.#outputs.values()) for (const output of outputs) output.destroy();
        this.#outputs.clear();
    }
}
/** @param {UserProcessDependencies & {ipcMain:Pick<import('../../core/native/authorized-ipc').MainIpcTransport,"handle">}} dependencies */
function registerUserProcessIpc(dependencies) {
    const service = new UserProcessService(dependencies);
    dependencies.ipcMain.handle(IPC_CHANNELS.USER_PROCESSES_START, (event, home) => service.execute(event, home));
    registerQuitCleanup(dependencies.app, () => service.close());
    return service;
}
module.exports = { SavedProcessCatalog, UserProcessService, registerUserProcessIpc };
