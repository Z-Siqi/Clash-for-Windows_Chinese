// @ts-check
"use strict";

const PROXY_SCRIPT = Symbol("proxy-script");
const PROFILE_SCRIPT = Symbol("profile-script");

/** @typedef {{state:{app:{clashPath:string,settings:{scriptsText?:string}}},dispatch:(name:string)=>Promise<string>}} ScriptStore */
/** @typedef {{axios:typeof import("axios").default,yaml:typeof import("yaml"),fs:typeof import("node:fs"),Console:typeof import("node:console").Console,compileScript:(source:string,filename?:string)=>unknown}} ScriptDependencies */
/** @typedef {(title:string,body?:string,options?:{silent?:boolean},onClick?:()=>void)=>void} ScriptNotify */
/** @typedef {ScriptDependencies & {store:ScriptStore,notify:ScriptNotify,showMessageBox:(options:unknown)=>Promise<unknown>,resolveHost:(name:string,type?:string)=>Promise<unknown>}} RunnerDependencies */
/** @typedef {{code?:string,file?:string}} ScriptSource */
class UserScriptRunner {
    /** @param {RunnerDependencies} dependencies */
    constructor({ store, axios, yaml, fs, Console, compileScript, notify, showMessageBox, resolveHost }) {
        this.store = store;
        this.axios = axios;
        this.yaml = yaml;
        this.fs = fs;
        this.Console = Console;
        this.compileScript = compileScript;
        this.notify = notify;
        this.showMessageBox = showMessageBox;
        this.resolveHost = resolveHost;
    }
    /** @param {ScriptSource} [script] @returns {Promise<(...args:unknown[])=>unknown>} */
    async loadScript(script = {}) {
        const code = script?.code || "";
        const file = script?.file || "";
        if (code)
            return /** @type {{run:(...args:unknown[])=>unknown}} */ (this.compileScript(`'use strict';\n${code}`)).run;
        if (file) {
            const source = await this.fs.promises.readFile(file, "utf8");
            return /** @type {{run:(...args:unknown[])=>unknown}} */ (
                this.compileScript(`'use strict';\n${source}`, file)
            ).run;
        }
        return () => "";
    }
    /** @param {unknown} payload @param {symbol} type */
    async run(payload, type) {
        const logPath = await this.store.dispatch("getScriptLogPath");
        const stream = this.fs.createWriteStream(logPath);
        const finished =
            typeof stream.once === "function"
                ? new Promise((resolve) => {
                      stream.once("finish", resolve);
                      stream.once("error", resolve);
                  })
                : null;
        try {
            await this.execute(payload, type, stream);
        } finally {
            stream.end?.();
            if (finished) await finished;
        }
    }
    /** @param {unknown} payload @param {symbol} type @param {import("node:fs").WriteStream} stream */
    async execute(payload, type, stream) {
        const context = {
            axios: this.axios,
            yaml: this.yaml,
            homeDir: this.store.state.app.clashPath,
            console: new this.Console(stream),
            notify: this.notify,
            dialog: this.showMessageBox,
            resolveHost: this.resolveHost
        };
        /** @type {{proxy?:ScriptSource,profile?:ScriptSource}} */
        let scripts = {};
        const text = this.store.state.app.settings.scriptsText;
        if (text)
            try {
                scripts = this.yaml.parse(text).scripts || {};
            } catch (_error) {
                /* Malformed optional script settings leave no configured script to execute. */
            }
        if (type === PROXY_SCRIPT) await (await this.loadScript(scripts.proxy))(payload, context);
        else if (type === PROFILE_SCRIPT) await (await this.loadScript(scripts.profile))(payload, context);
    }
}

/** @param {RunnerDependencies} dependencies */
function createUserScriptRunner(dependencies) {
    return new UserScriptRunner(dependencies);
}

module.exports = { UserScriptRunner, PROFILE_SCRIPT, PROXY_SCRIPT, createUserScriptRunner };
