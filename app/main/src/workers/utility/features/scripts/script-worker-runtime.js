// @ts-check
"use strict";

const { createUserScriptRunner, PROFILE_SCRIPT, PROXY_SCRIPT } = require("./user-script-runner");

/** @typedef {import("./user-script-runner").ScriptDependencies} ScriptDependencies */
/** @typedef {import("../profiles/profile-worker-runtime").UtilityPort} UtilityPort */
/** @typedef {{parentPort:UtilityPort} & ScriptDependencies} WorkerDependencies */
/** @typedef {{type:"run",job:number,home:string,logPath:string,scriptsText?:string,payload:unknown} & ({scriptType:"tray",trayCode:string,trayPath:string}|{scriptType:"mixin",mixinCode:string}|{scriptType:"profile"|"proxy"})} RunMessage */
/** @typedef {RunMessage | {type:"effect-result",id:number,ok:boolean,value?:unknown} | {type:"notification-click",id:number}} WorkerMessage */
class ScriptWorkerRuntime {
    /** @param {WorkerDependencies} dependencies */
    constructor({ parentPort, axios, yaml, fs, Console, compileScript }) {
        this.parentPort = parentPort;
        this.runnerDependencies = { axios, yaml, fs, Console, compileScript };
        this.sequence = 0;
        /** @type {Map<number,{resolve:(value:unknown)=>void,reject:(reason:Error)=>void}>} */
        this.pending = new Map();
        /** @type {Map<number,()=>void>} */
        this.clicks = new Map();
        this.onMessage = (/** @type {{data:unknown}} */ event) =>
            this.receive(/** @type {WorkerMessage} */ (event.data));
    }
    start() {
        this.parentPort.on("message", this.onMessage);
        return this;
    }
    /** @param {number} job @param {string} method @param {unknown[]} args @param {()=>void} [onClick] @returns {Promise<unknown>} */
    effect(job, method, args, onClick) {
        const id = ++this.sequence;
        if (onClick) this.clicks.set(id, onClick);
        return new Promise((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            this.parentPort.postMessage({ type: "effect", job, id, method, args });
        });
    }
    /** @param {number} job @param {string} title @param {string} [body] @param {{silent?:boolean}} [options] @param {()=>void} [onClick] */
    notify(job, title, body = "", options = { silent: true }, onClick) {
        this.effect(job, "notify", [title, body, options], onClick).catch(() => {
            // A closed renderer cannot receive an optional script notification.
        });
    }
    /** @param {RunMessage} message */
    async run(message) {
        const { axios, yaml, compileScript } = this.runnerDependencies;
        if (message.scriptType === "tray") {
            return /** @type {{run:()=>unknown}} */ (
                compileScript(`'use strict';\n${message.trayCode}`, message.trayPath)
            ).run();
        }
        if (message.scriptType === "mixin") {
            return /** @type {{parse:(payload:unknown,context:object)=>unknown}} */ (
                compileScript(message.mixinCode)
            ).parse(message.payload, {
                axios,
                yaml,
                notify: (/** @type {string} */ title, body = "", silent = true) =>
                    this.notify(message.job, title, body, { silent })
            });
        }
        const runner = createUserScriptRunner({
            ...this.runnerDependencies,
            store: {
                state: { app: { clashPath: message.home, settings: { scriptsText: message.scriptsText } } },
                dispatch: async () => message.logPath
            },
            notify: (title, body, options, onClick) => this.notify(message.job, title, body, options, onClick),
            showMessageBox: (options) => this.effect(message.job, "dialog", [options]),
            resolveHost: (name, type) => this.effect(message.job, "resolveHost", [name, type])
        });
        await runner.run(message.payload, message.scriptType === "profile" ? PROFILE_SCRIPT : PROXY_SCRIPT);
    }
    /** @param {WorkerMessage} message */
    async receive(message) {
        if (message.type === "effect-result") {
            const result = this.pending.get(message.id);
            if (!result) return;
            this.pending.delete(message.id);
            message.ok ? result.resolve(message.value) : result.reject(new Error("Script context operation failed"));
            return;
        }
        if (message.type === "notification-click") {
            this.clicks.get(message.id)?.();
            this.clicks.delete(message.id);
            return;
        }
        if (message.type !== "run") return;
        try {
            const value = await this.run(message);
            const result = {
                type: "result",
                job: message.job,
                ok: true,
                ...(message.scriptType === "tray" || message.scriptType === "mixin" ? { value } : {})
            };
            this.parentPort.postMessage(result);
        } catch (_error) {
            this.parentPort.postMessage({ type: "result", job: message.job, ok: false });
        }
    }
}

/** @param {WorkerDependencies} dependencies */
function createScriptWorkerRuntime(dependencies) {
    return new ScriptWorkerRuntime(dependencies).start();
}
module.exports = { ScriptWorkerRuntime, createScriptWorkerRuntime };
