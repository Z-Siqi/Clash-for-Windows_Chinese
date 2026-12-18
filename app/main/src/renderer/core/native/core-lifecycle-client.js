// @ts-check
"use strict";
const { RequestIds } = require("./request-ids");
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { bindClientMethods, responseRecord } = require("./client-support");

/** @typedef {{processHandle:{pid?:number}|null,serviceMode?:boolean,fallback?:boolean,reason?:string,skipped?:boolean}} CoreStartResult */
/** @typedef {import("../../../shared/core/ipc/contracts").CoreStartRequest & {onCoreReady?:()=>unknown,onLogFile?:(file:string)=>void,onServiceFallback:(reason?:string)=>unknown}} CoreStartOptions */
/** @typedef {{ipcRenderer:Pick<import("../../../shared/core/ipc/contracts").RendererIpc,"invoke"|"on"> & Partial<Pick<import("../../../shared/core/ipc/contracts").RendererIpc,"removeListener">>}} CoreLifecycleClientDependencies */
class CoreLifecycleClient {
    #ids = new RequestIds();
    #ipc;
    /** @type {import("../../../shared/core/ipc/contracts").IpcListener} */
    #receive;
    #closed = false;
    /** @type {{id:number,options:CoreStartOptions}|undefined} */ #current;
    /** @param {CoreLifecycleClientDependencies} dependencies */
    constructor({ ipcRenderer }) {
        this.#ipc = ipcRenderer;
        bindClientMethods(this, ["dispose", "start", "stop", "getStatus", "getServiceState"]);
        this.#receive = (_event, value) => {
            const message = responseRecord(value);
            const current = this.#current;
            if (!current || message.requestId !== current.id) return;
            if (message.type === "log" && typeof message.value === "string") current.options.onLogFile?.(message.value);
            else if (message.type === "ready")
                Promise.resolve(current.options.onCoreReady?.()).catch(() => {
                    /* Readiness callbacks are advisory; the lifecycle result settles independently. */
                });
        };
        this.#ipc.on(IPC_CHANNELS.CORE_LIFECYCLE_EVENT, this.#receive);
    }
    dispose() {
        if (this.#closed) return;
        this.#closed = true;
        this.#ipc.removeListener?.(IPC_CHANNELS.CORE_LIFECYCLE_EVENT, this.#receive);
        this.#current = undefined;
    }
    /** @param {CoreStartOptions} options @returns {Promise<CoreStartResult>} */
    async start(options) {
        if (this.#closed) throw new Error("Core lifecycle client has been disposed");
        const run = (this.#current = { id: this.#ids.next(), options });
        try {
            const result = await /** @type {Promise<CoreStartResult>} */ (
                this.#ipc.invoke(IPC_CHANNELS.CORE_LIFECYCLE, "start", {
                    requestId: run.id,
                    clashPath: options.clashPath,
                    coreType: options.coreType,
                    logLevel: options.logLevel,
                    isLocalMode: options.isLocalMode,
                    lightweightMode: options.lightweightMode
                })
            );
            if (this.#current === run && result.fallback) await options.onServiceFallback(result.reason);
            return result;
        } catch (error) {
            if (this.#current === run) this.#current = undefined;
            throw error;
        }
    }
    /** @param {{lightweightMode?:boolean}} options */
    stop(options) {
        this.#current = undefined;
        return this.#ipc.invoke(IPC_CHANNELS.CORE_LIFECYCLE, "stop", { lightweightMode: options.lightweightMode });
    }
    /** @returns {Promise<{connected:boolean,mixedPort:number | undefined}>} */
    getStatus() {
        return /** @type {Promise<{connected:boolean,mixedPort:number | undefined}>} */ (
            this.#ipc.invoke(IPC_CHANNELS.CORE_LIFECYCLE, "status")
        );
    }
    /** @returns {Promise<{managed:boolean,local:boolean,reason:string}>} */
    getServiceState() {
        return /** @type {Promise<{managed:boolean,local:boolean,reason:string}>} */ (
            this.#ipc.invoke(IPC_CHANNELS.CORE_LIFECYCLE, "service-state")
        );
    }
}
/** @param {CoreLifecycleClientDependencies} dependencies */
function createCoreLifecycleClient(dependencies) {
    return Object.freeze(new CoreLifecycleClient(dependencies));
}
module.exports = { CoreLifecycleClient, createCoreLifecycleClient };
