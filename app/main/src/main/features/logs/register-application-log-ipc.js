// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
/** @typedef {import('../../core/native/authorized-ipc').MainIpcEvent} MainIpcEvent */
/** @typedef {"info"|"warn"|"error"} ApplicationLogLevel */
/** @typedef {{data:unknown,date:Date,level:string}} LogMessage */
/** @typedef {Partial<Record<ApplicationLogLevel,(...messages:string[])=>unknown>> & {transports:{console:{format?:unknown},file:{format?:unknown,getFile:()=>{path:string}}}}} ApplicationLogger */
/** @typedef {{getSensitiveValues?:()=>unknown[],now?:()=>number}} ApplicationLogPolicyDependencies */
/**
 * @typedef {{getMainWindow:()=>{webContents:{mainFrame:unknown}}|null|undefined,
 * app:{getPath:(name:"temp")=>string},fs:typeof import("node:fs"),path:Pick<typeof import("node:path"),
 * "dirname"|"join">,shell:{openPath:(file:string)=>unknown},
 * logger:ApplicationLogger} & ApplicationLogPolicyDependencies} ApplicationLogDependencies
 */

/** Owns renderer log bounds, the rolling budget and credential redaction. */
class ApplicationLogPolicy {
    #dependencies;
    #windowStarted = 0;
    #now;
    #count = 0;
    /** @param {ApplicationLogPolicyDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
        this.#now = dependencies.now || (() => performance.now());
    }
    /** @param {unknown} level @param {unknown} messages */
    prepare(level, messages) {
        if (
            typeof level !== "string" ||
            !["info", "warn", "error"].includes(level) ||
            !Array.isArray(messages) ||
            messages.length > 8 ||
            messages.some((message) => typeof message !== "string" || message.length > 8192)
        )
            return null;
        const now = this.#now();
        if (now - this.#windowStarted > 1000) {
            this.#windowStarted = now;
            this.#count = 0;
        }
        if (++this.#count > 256) return null;
        const sensitive = this.#dependencies.getSensitiveValues?.() || [];
        const textMessages = /** @type {string[]} */ (messages);
        return {
            level: /** @type {ApplicationLogLevel} */ (level),
            messages: textMessages.map((message) => this.#redact(message, sensitive))
        };
    }
    /** @param {string} message @param {unknown[]} sensitive */
    #redact(message, sensitive) {
        let text = message;
        for (const value of sensitive)
            if (typeof value === "string" && value.length > 0) text = text.split(value).join("<redacted>");
        return text;
    }
}

/** Opens fixed owned logs asynchronously and adapts sanitized writes to the logger. */
class ApplicationLogService {
    #dependencies;
    #policy;
    /** @param {ApplicationLogDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
        this.#policy = new ApplicationLogPolicy(dependencies);
        dependencies.logger.transports.console.format = (/** @type {LogMessage} */ message) => message.data;
        dependencies.logger.transports.file.format = (/** @type {LogMessage} */ message) =>
            `time="${message.date}" level=${message.level} msg="${message.data}"`;
    }
    /** @param {MainIpcEvent} event */
    #authorize(event) {
        const owner = this.#dependencies.getMainWindow()?.webContents;
        if (!owner || event.sender !== owner || event.senderFrame !== owner.mainFrame)
            throw Error("Invalid application log sender");
    }
    /** @param {MainIpcEvent} event @param {unknown} level @param {unknown} messages */
    write(event, level, messages) {
        try {
            this.#authorize(event);
        } catch (_error) {
            return;
        }
        const entry = this.#policy.prepare(level, messages);
        if (entry) this.#dependencies.logger[entry.level]?.(...entry.messages);
    }
    /** @param {MainIpcEvent} event @param {unknown} kind */
    async open(event, kind) {
        this.#authorize(event);
        const { logger, path, shell, fs, app } = this.#dependencies;
        if (kind === "gui") return shell.openPath(path.dirname(logger.transports.file.getFile().path));
        if (kind !== "parser" && kind !== "script") throw Error("Unsupported application log");
        const root = await fs.promises.realpath(app.getPath("temp")),
            target = path.join(root, `cfw-${kind}.log`);
        try {
            await fs.promises.writeFile(target, "", { flag: "wx", mode: 0o600 });
        } catch (error) {
            if (!(error instanceof Error) || !("code" in error) || error.code !== "EEXIST")
                throw Error("Application log open failed");
        }
        const metadata = await fs.promises.lstat(target);
        if (
            metadata.isSymbolicLink() ||
            (await fs.promises.realpath(target)) !== target ||
            !(await fs.promises.stat(target)).isFile()
        )
            throw Error("Invalid application log file");
        return shell.openPath(target);
    }
}
/** @param {ApplicationLogDependencies & {ipcMain:import('../../core/native/authorized-ipc').MainIpcTransport}} dependencies */
function registerApplicationLogIpc(dependencies) {
    const service = new ApplicationLogService(dependencies);
    dependencies.ipcMain.on(IPC_CHANNELS.APPLICATION_LOG_WRITE, (event, level, messages) =>
        service.write(event, level, messages)
    );
    dependencies.ipcMain.handle(IPC_CHANNELS.APPLICATION_LOG_OPEN, (event, kind) => service.open(event, kind));
    return service;
}
module.exports = { ApplicationLogPolicy, ApplicationLogService, registerApplicationLogIpc };
