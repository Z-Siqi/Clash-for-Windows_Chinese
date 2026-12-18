// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { createTranslator } = require("../../../shared/core/i18n/language");
const { SavedScriptRepository } = require("./saved-script-repository");
const { UserScriptSourcePolicy, MixinSyntaxPolicy } = require("./user-script-source-policy");
const { DashboardDocumentLifetime } = require("../../core/native/dashboard-document-lifetime");
const { UserScriptJob } = require("./user-script-job");
/** @typedef {import('../../core/native/authorized-ipc').MainIpcEvent} MainIpcEvent */
/** @typedef {{webContents:{mainFrame:unknown,on?:(event:string,listener:(...args:unknown[])=>void)=>unknown,once?:(event:string,listener:()=>void)=>unknown},show?:()=>void}} ScriptWindow */
/** @typedef {{on:(event:string,listener:(message:unknown)=>void)=>unknown,postMessage:(message:Record<string,unknown>)=>void,kill:()=>unknown}} ScriptWorker */
/** @typedef {{on:(event:"close"|"click",listener:()=>void)=>unknown,show:()=>void,close?:()=>void}} ScriptNotification */
/**
 * @typedef {import('./saved-script-repository').SavedScriptDependencies['app'] &
 * {getPath:(name:'home'|'exe'|'temp')=>string,once:(event:"will-quit",listener:()=>void)=>unknown}} ScriptApp
 * @typedef {import('./saved-script-repository').SavedScriptDependencies & {app:ScriptApp,
 * getMainWindow:()=>ScriptWindow|null|undefined,
 * forkWorker:(file:string,args:string[],options:{serviceName:string,stdio:'ignore'})=>ScriptWorker,
 * workerPath:string,dialog:{showMessageBox:(window:ScriptWindow,options:Record<string,unknown>)=>Promise<unknown>},
 * Notification:new(options:Record<string,unknown>)=>ScriptNotification,
 * clashApi:{queryDns:(name:string,type?:string)=>Promise<{data:unknown}>},
 * getLanguage?:()=>{ok:()=>string},clock?:import('./user-script-job').ScriptClock}} UserScriptDependencies
 */

/** Owns pending requests, one utility worker and the native effects granted to live jobs. */
class UserScriptService {
    #dependencies;
    #repository;
    #sources;
    #syntax;
    #clock;
    #sequence = 0;
    #closed = false;
    /** @type {ScriptWindow['webContents']|undefined} */
    #dashboard;
    /** @type {ScriptWorker|undefined} */
    #worker;
    /** @type {Map<number,UserScriptJob>} */
    #jobs = new Map();
    /** @type {Set<Promise<void>>} */
    #preparations = new Set();
    /** @type {Set<ScriptNotification>} */
    #notifications = new Set();
    /** @type {WeakSet<ScriptWindow['webContents']>} */
    #observed = new WeakSet();
    /** @param {UserScriptDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
        this.#repository = new SavedScriptRepository(dependencies);
        this.#sources = new UserScriptSourcePolicy(this.#repository, dependencies.yaml);
        this.#syntax = new MixinSyntaxPolicy((source) => new (require("node:vm").Script)(source));
        this.#clock = dependencies.clock || { now: () => performance.now(), setTimeout, clearTimeout };
    }
    /** @param {MainIpcEvent} event @param {string} message */
    #authorize(event, message) {
        const window = this.#dependencies.getMainWindow();
        if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame)
            throw Error(message);
        return window;
    }
    /** @param {MainIpcEvent} event @param {unknown} source */
    validateMixin(event, source) {
        this.#authorize(event, "Invalid Mixin validation sender");
        return this.#syntax.validate(source);
    }
    /** @param {MainIpcEvent} event @param {unknown} value */
    execute(event, value) {
        const window = this.#authorize(event, "User script request did not originate from the dashboard main frame");
        const request = value && typeof value === "object" ? /** @type {Record<string,unknown>} */ (value) : {};
        if (
            typeof request.scriptType !== "string" ||
            !["profile", "proxy", "mixin", "tray"].includes(request.scriptType)
        )
            throw Error("Unsupported user script type");
        if (typeof request.home !== "string" || !this.#repository.allows(request.home))
            throw Error("Unsupported user script home");
        if (this.#closed) throw Error("User script service is closed");
        if (this.#dashboard && this.#dashboard !== window.webContents) this.#retire();
        this.#dashboard = window.webContents;
        if (this.#jobs.size >= 16) throw Error("Too many pending user scripts");
        this.#observe(window);
        const id = ++this.#sequence;
        const job = new UserScriptJob(id, window, this.#clock, () => this.#expire(job));
        // Reserve before IO: pending settings/tray reads count toward the same limit.
        this.#jobs.set(id, job);
        const preparing = this.#prepare(
            job,
            {
                home: request.home,
                scriptType: /** @type {import('./user-script-source-policy').ScriptRequest['scriptType']} */ (
                    request.scriptType
                ),
                payload: request.payload
            },
            event.senderFrame
        );
        this.#preparations.add(preparing);
        void preparing.finally(() => this.#preparations.delete(preparing));
        return job.promise;
    }
    /** @param {ScriptWindow} window */
    #observe(window) {
        if (this.#observed.has(window.webContents)) return;
        this.#observed.add(window.webContents);
        const retire = () => {
            if (this.#dashboard === window.webContents) this.#retire();
        };
        new DashboardDocumentLifetime(window.webContents, retire);
    }
    /** @param {UserScriptJob} job @param {import('./user-script-source-policy').ScriptRequest} request @param {unknown} frame */
    async #prepare(job, request, frame) {
        try {
            const result = await this.#sources.prepare(request);
            if (!this.#live(job)) return;
            if (
                this.#dependencies.getMainWindow()?.webContents !== job.window.webContents ||
                job.window.webContents.mainFrame !== frame
            )
                throw Error("User script dashboard changed");
            if (!result.dispatch) return this.#complete(job, result.value);
            const worker = this.#getWorker();
            job.worker = worker;
            job.showNotifications = result.source.showNotifications;
            const { showNotifications: _showNotifications, ...source } = result.source;
            this.#post(worker, {
                type: "run",
                job: job.id,
                ...source,
                logPath: this.#dependencies.path.join(this.#dependencies.app.getPath("temp"), "cfw-script.log")
            });
        } catch (_error) {
            this.#fail(job, Error("User script could not be started"));
        }
    }
    /** @param {UserScriptJob} job */
    #live(job) {
        if (!job.pending || this.#jobs.get(job.id) !== job || this.#closed) return false;
        if (job.expired) {
            this.#expire(job);
            return false;
        }
        return true;
    }
    /** @param {UserScriptJob} job @param {unknown} value */
    #complete(job, value) {
        this.#jobs.delete(job.id);
        job.resolve(value);
    }
    /** @param {UserScriptJob} job @param {Error} error */
    #fail(job, error) {
        this.#jobs.delete(job.id);
        job.reject(error);
    }
    /** @param {UserScriptJob} job */
    #expire(job) {
        if (!job.pending) return;
        if (job.worker && job.worker === this.#worker) this.#retire();
        else this.#fail(job, Error("User script timed out"));
    }
    #getWorker() {
        if (this.#worker) return this.#worker;
        const worker = this.#dependencies.forkWorker(this.#dependencies.workerPath, [], {
            serviceName: "CFW user scripts",
            stdio: "ignore"
        });
        this.#worker = worker;
        worker.on("exit", () => {
            if (this.#worker === worker) this.#retire(false);
        });
        worker.on("message", (message) => {
            if (this.#worker === worker) void this.#message(worker, message);
        });
        return worker;
    }
    /** @param {ScriptWorker} worker @param {Record<string,unknown>} message */
    #post(worker, message) {
        if (this.#worker !== worker || this.#closed) return;
        try {
            worker.postMessage(message);
        } catch (_error) {
            this.#retire();
        }
    }
    /** @param {ScriptWorker} worker @param {unknown} input */
    async #message(worker, input) {
        if (!input || typeof input !== "object") return;
        const message = /** @type {Record<string,unknown>} */ (input);
        const job = typeof message.job === "number" ? this.#jobs.get(message.job) : undefined;
        if (!job || job.worker !== worker || !this.#live(job)) return;
        if (message.type === "result") {
            if (message.ok === true) this.#complete(job, message.value);
            else this.#fail(job, Error("User script failed"));
            return;
        }
        if (
            message.type !== "effect" ||
            typeof message.id !== "number" ||
            !Number.isSafeInteger(message.id) ||
            !Array.isArray(message.args)
        )
            return;
        try {
            if (
                this.#dependencies.getMainWindow()?.webContents !== job.window.webContents ||
                job.window.webContents.mainFrame !== job.frame
            )
                throw Error("User script dashboard changed");
            const value = await this.#effect(worker, job, message.id, message.method, message.args);
            // An effect admitted before completion still needs its RPC reply. Native
            // permissions are already revoked by removing the completed job above.
            if (this.#worker === worker && (!job.pending || this.#live(job)))
                this.#post(worker, { type: "effect-result", id: message.id, ok: true, value });
        } catch (_error) {
            if (this.#worker === worker && (!job.pending || this.#live(job)))
                this.#post(worker, { type: "effect-result", id: message.id, ok: false });
        }
    }
    /** @param {ScriptWorker} worker @param {UserScriptJob} job @param {number} id @param {unknown} method @param {unknown[]} args */
    async #effect(worker, job, id, method, args) {
        const { dialog, clashApi, Notification, getLanguage } = this.#dependencies;
        if (method === "dialog")
            return dialog.showMessageBox(job.window, {
                title: "Clash for Windows",
                buttons: [getLanguage ? getLanguage().ok() : String(createTranslator(1).t("ok", {}))],
                ...this.#options(args[0])
            });
        if (method === "resolveHost") {
            if (typeof args[0] !== "string" || (args[1] !== undefined && typeof args[1] !== "string"))
                throw Error("Invalid DNS script operation");
            return (await clashApi.queryDns(args[0], args[1])).data;
        }
        if (method !== "notify") throw Error("Unsupported script context operation");
        if (!job.showNotifications) return;
        const options = this.#options(args[2]);
        const notification = new Notification({
            ...options,
            title: String(args[0]),
            body: String(args[1] || ""),
            silent: true
        });
        this.#notifications.add(notification);
        notification.on("close", () => this.#notifications.delete(notification));
        notification.on("click", () => {
            if (
                this.#worker !== worker ||
                this.#closed ||
                this.#dependencies.getMainWindow()?.webContents !== job.window.webContents ||
                job.window.webContents.mainFrame !== job.frame
            )
                return;
            if (!options.hideWindowOnClick) job.window.show?.();
            this.#post(worker, { type: "notification-click", id });
        });
        notification.show();
    }
    /** @param {unknown} value @returns {Record<string,unknown>} */
    #options(value) {
        return value && typeof value === "object" && !Array.isArray(value)
            ? /** @type {Record<string,unknown>} */ (value)
            : {};
    }
    /** @param {boolean} [kill] */
    #retire(kill = true) {
        const worker = this.#worker;
        this.#worker = undefined;
        for (const job of this.#jobs.values()) job.reject(Error("User script worker stopped"));
        this.#jobs.clear();
        for (const notification of this.#notifications) {
            try {
                notification.close?.();
            } catch (_error) {
                /* A native notification may already be closed. */
            }
        }
        this.#notifications.clear();
        if (kill && worker) {
            try {
                worker.kill();
            } catch (_error) {
                /* The owned utility process may already have exited. */
            }
        }
    }
    close() {
        this.#closed = true;
        this.#retire();
    }
    drainPreparations() {
        if (!this.#closed) throw Error("Close user scripts before draining their preparation work");
        // Worker cancellation stays immediate. Explicit IO quiescence lets
        // teardown wait for every already-owned descriptor to close.
        return Promise.all([...this.#preparations]).then(() => undefined);
    }
}

/** @param {UserScriptDependencies & {ipcMain:Pick<import('../../core/native/authorized-ipc').MainIpcTransport,'handle'>}} dependencies */
function registerUserScriptIpc(dependencies) {
    const service = new UserScriptService(dependencies);
    dependencies.ipcMain.handle(IPC_CHANNELS.MIXIN_CODE_VALIDATE, (event, source) =>
        service.validateMixin(event, source)
    );
    dependencies.ipcMain.handle(IPC_CHANNELS.USER_SCRIPT, (event, request) => service.execute(event, request));
    dependencies.app.once("will-quit", () => service.close());
    return service;
}
module.exports = { registerUserScriptIpc, UserScriptService };
