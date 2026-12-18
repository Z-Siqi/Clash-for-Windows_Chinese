// @ts-check
"use strict";
const { RequestIds } = require("./request-ids");
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { bindClientMethods, responseRecord } = require("./client-support");

/** @typedef {object | number} StreamTimer */
/** @typedef {{message:string,error:string,open:undefined,close:undefined}} StreamEvents */
/** @typedef {keyof StreamEvents} StreamEvent */
/**
 * @typedef {{
 *     ipcRenderer: Pick<import("../../../shared/core/ipc/contracts").RendererIpc, "invoke" | "on"> &
 *         Partial<Pick<import("../../../shared/core/ipc/contracts").RendererIpc, "removeListener">>;
 *     isReady: () => boolean;
 *     schedule?: (callback: () => void, delay: number) => StreamTimer;
 *     cancel?: (handle: StreamTimer) => void;
 * }} CoreStreamDependencies
 */
/** @typedef {{isReady:()=>boolean,nextId:()=>number,attach:(id:number,stream:CoreStream,endpoint:string,query:unknown[])=>void,release:(id:number)=>void,retire:(stream:CoreStream)=>void,schedule:(callback:()=>void,delay:number)=>StreamTimer,cancel:(handle:StreamTimer)=>void}} StreamHost */
class CoreStream {
    #host;
    #endpoint;
    #query;
    /** @type {number | undefined} */ #id;
    /** @type {StreamTimer | undefined} */ #retryTimer;
    #stopped = false;
    /** @type {Map<StreamEvent,((value:unknown)=>unknown)[]>} */ #listeners = new Map();
    readyState = 0;
    /** @param {{host:StreamHost,endpoint:string,query:unknown[]}} dependencies */
    constructor({ host, endpoint, query }) {
        this.#host = host;
        this.#endpoint = endpoint;
        this.#query = query;
        bindClientMethods(this, ["on", "emit", "terminate", "reconnect", "close"]);
    }
    /** @template {StreamEvent} Event @param {Event} type @param {(value:StreamEvents[Event])=>unknown} callback */
    on(type, callback) {
        const callbacks = this.#listeners.get(type) || [];
        callbacks.push((value) => callback(/** @type {StreamEvents[Event]} */ (value)));
        this.#listeners.set(type, callbacks);
        return this;
    }
    /** @param {StreamEvent} type @param {unknown} [value] */
    emit(type, value) {
        if ((type === "message" || type === "error") && typeof value !== "string") return;
        for (const callback of this.#listeners.get(type) || []) callback(value);
    }
    terminate() {
        this.#stopped = true;
        this.#host.retire(this);
        this.#listeners.clear();
        this.readyState = 3;
        if (this.#retryTimer !== undefined) this.#host.cancel(this.#retryTimer);
        this.#retryTimer = undefined;
        this.#release();
    }
    reconnect() {
        if (this.#stopped || this.#retryTimer !== undefined) return;
        this.readyState = 0;
        this.#release();
        this.#retryTimer = this.#host.schedule(() => {
            this.#retryTimer = undefined;
            this.connect();
        }, 1000);
    }
    close() {
        this.terminate();
    }
    #release() {
        if (this.#id === undefined) return;
        this.#host.release(this.#id);
        this.#id = undefined;
    }
    connect() {
        if (this.#stopped) return;
        if (!this.#host.isReady()) {
            this.reconnect();
            return;
        }
        this.#id = this.#host.nextId();
        this.#host.attach(this.#id, this, this.#endpoint, this.#query);
    }
    /** @param {number} id */
    startFailed(id) {
        if (this.#stopped || this.#id !== id) return;
        this.emit("error", "Controller stream unavailable");
        this.reconnect();
    }
}
class CoreStreamClient {
    #ids = new RequestIds();
    #deps;
    #closed = false;
    /** @type {import("../../../shared/core/ipc/contracts").IpcListener} */
    #receive;
    /** @type {Set<CoreStream>} */ #owned = new Set();
    /** @type {Map<number,CoreStream>} */ #streams = new Map();
    /** @param {CoreStreamDependencies} dependencies */
    constructor({
        schedule = (callback, delay) => setTimeout(callback, delay),
        cancel = (handle) => clearTimeout(/** @type {ReturnType<typeof setTimeout>} */ (handle)),
        ...dependencies
    }) {
        this.#deps = { ...dependencies, schedule, cancel };
        bindClientMethods(this, ["openStream", "dispose"]);
        this.#receive = (_event, value) => {
            const message = responseRecord(value);
            if (typeof message.id !== "number") return;
            const stream = this.#streams.get(message.id);
            if (!stream) return;
            const type = message.type;
            if (type !== "open" && type !== "message" && type !== "close" && type !== "error") return;
            if (type === "open") stream.readyState = 1;
            stream.emit(type, message.value);
            if (type === "close" || type === "error") stream.reconnect();
        };
        this.#deps.ipcRenderer.on(IPC_CHANNELS.CLASH_STREAM_EVENT, this.#receive);
    }
    /** @param {number} id */
    #release(id) {
        this.#streams.delete(id);
        this.#deps.ipcRenderer.invoke(IPC_CHANNELS.CLASH_STREAM, "stop", { id }).catch(() => {
            /* Main-process teardown can close the stream before this request arrives. */
        });
    }
    /** @param {number} id @param {CoreStream} stream @param {string} endpoint @param {unknown[]} query */
    #attach(id, stream, endpoint, query) {
        this.#streams.set(id, stream);
        this.#deps.ipcRenderer
            .invoke(IPC_CHANNELS.CLASH_STREAM, "start", { id, endpoint, query })
            .catch(() => stream.startFailed(id));
    }
    /** @param {string} endpoint @param {unknown[]} [query] */
    openStream(endpoint, query = []) {
        if (this.#closed) throw new Error("Controller streams have been disposed");
        const stream = new CoreStream({
            endpoint,
            query,
            host: {
                isReady: this.#deps.isReady,
                nextId: () => this.#ids.next(),
                attach: (id, owned, name, parameters) => this.#attach(id, owned, name, parameters),
                release: (id) => this.#release(id),
                retire: (owned) => {
                    this.#owned.delete(owned);
                },
                schedule: this.#deps.schedule,
                cancel: this.#deps.cancel
            }
        });
        this.#owned.add(stream);
        stream.connect();
        return stream;
    }
    dispose() {
        if (this.#closed) return;
        this.#closed = true;
        this.#deps.ipcRenderer.removeListener?.(IPC_CHANNELS.CLASH_STREAM_EVENT, this.#receive);
        for (const stream of this.#owned) stream.terminate();
    }
}
/** @param {CoreStreamDependencies} dependencies */
function createCoreStreamClient(dependencies) {
    const client = new CoreStreamClient(dependencies);
    return Object.assign(client.openStream, { dispose: client.dispose });
}
module.exports = { CoreStream, CoreStreamClient, createCoreStreamClient };
