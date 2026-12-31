// @ts-check
"use strict";
const { registerQuitCleanup } = require("../../core/native/quit-cleanup");

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { sendToRenderer } = require("../../core/native/ipc-sender");
const { DashboardDocumentLifetime } = require("../../core/native/dashboard-document-lifetime");
const { createWebSocketFactory } = require("../../../shared/core/network/clash-clients");
/** @typedef {import('../../core/native/ipc-sender').RendererTarget & {mainFrame:unknown,isDestroyed:()=>boolean,on:(name:string,listener:(...args:unknown[])=>void)=>unknown,once:(name:'destroyed',listener:()=>void)=>unknown}} StreamOwner */
/**
 * @typedef {object} ControllerStreamDependencies
 * @property {()=>{webContents:StreamOwner}|null|undefined} getMainWindow
 * @property {()=>{controllerPort:number,secret?:string}|null|undefined} getConnectionInfo
 * @property {typeof import('ws')} WebSocket
 * @property {{once:(name:'will-quit',listener:()=>void)=>unknown}} [app]
 */

/** Restricts streams to named controller endpoints and their fixed query options. */
class ControllerStreamPolicy {
    /** @param {Record<string,unknown>} request */
    identity(request) {
        const id = request.id;
        if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0)
            throw Error("Invalid controller stream identity");
        return id;
    }
    /** @param {unknown} operation @param {Record<string,unknown>} request */
    subscription(operation, request) {
        const endpoint = request.endpoint,
            query = request.query || [];
        if (
            operation !== "start" ||
            typeof endpoint !== "string" ||
            !["traffic", "connections", "logs", "memory"].includes(endpoint)
        )
            throw Error("Unsupported controller stream");
        if (
            !Array.isArray(query) ||
            query.length > 2 ||
            query.some(
                (value) =>
                    endpoint !== "logs" ||
                    ![
                        "level=info",
                        "level=debug",
                        "level=warning",
                        "level=error",
                        "level=silent",
                        "format=structured"
                    ].includes(value)
            )
        )
            throw Error("Unsupported controller stream options");
        return { endpoint, query: /** @type {string[]} */ (query.slice()) };
    }
}

/** Owns a socket's event permission until its exact subscription is retired. */
class ControllerStreamSubscription {
    #socket;
    #owner;
    #frame;
    #current;
    #closed;
    #lost;
    #retired = false;
    /** @param {number} id @param {import('ws')} socket @param {StreamOwner} owner @param {()=>boolean} current @param {()=>void} closed @param {()=>void} lost */
    constructor(id, socket, owner, current, closed, lost) {
        this.id = id;
        this.#socket = socket;
        this.#owner = owner;
        this.#frame = owner.mainFrame;
        this.#current = current;
        this.#closed = closed;
        this.#lost = lost;
        socket.on("message", (payload) => this.#publish("message", payload.toString()));
        socket.on("open", () => this.#publish("open"));
        socket.on("error", () => this.#publish("error", "Controller stream unavailable"));
        socket.on("close", () => {
            if (this.#retired) return;
            this.#publish("close");
            this.#retired = true;
            this.#closed();
        });
    }
    /** @param {'message'|'open'|'error'|'close'} type @param {string} [value] */
    #publish(type, value) {
        if (this.#retired) return;
        if (!this.#current()) {
            this.#lost();
            return;
        }
        if (this.#owner.isDestroyed() || this.#owner.mainFrame !== this.#frame) {
            this.#lost();
            return;
        }
        try {
            sendToRenderer(this.#owner, IPC_CHANNELS.CLASH_STREAM_EVENT, { id: this.id, type, value });
        } catch (_error) {
            this.#lost();
        }
    }
    retire() {
        if (this.#retired) return;
        this.#retired = true;
        this.#socket.terminate();
    }
}

/** Owns one dashboard generation's bounded controller stream collection. */
class ControllerStreams {
    #dependencies;
    #policy = new ControllerStreamPolicy();
    #closed = false;
    /** @type {Map<number,ControllerStreamSubscription>} */
    #streams = new Map();
    /** @type {StreamOwner|undefined} */
    #owner;
    /** @type {WeakSet<StreamOwner>} */
    #observed = new WeakSet();
    /** @param {ControllerStreamDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }
    /** @param {StreamOwner} owner */
    #observe(owner) {
        if (this.#owner !== owner) {
            this.#retireAll();
            this.#owner = owner;
        }
        if (this.#observed.has(owner)) return;
        this.#observed.add(owner);
        const retire = () => {
            if (this.#owner === owner) this.#retireAll();
        };
        new DashboardDocumentLifetime(owner, retire);
    }
    /** @param {import('../../core/native/authorized-ipc').MainIpcEvent} event @param {unknown} operation @param {unknown} input */
    execute(event, operation, input) {
        const window = this.#dependencies.getMainWindow();
        if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame)
            throw Error("Controller stream request did not originate from the dashboard main frame");
        if (this.#closed) throw Error("Controller streams are closed");
        const request =
            input && typeof input === "object" && !Array.isArray(input)
                ? /** @type {Record<string,unknown>} */ (input)
                : {};
        const id = this.#policy.identity(request),
            owner = window.webContents;
        this.#observe(owner);
        if (operation === "stop") {
            this.#stop(id);
            return;
        }
        const definition = this.#policy.subscription(operation, request);
        if (this.#streams.has(id) || this.#streams.size >= 32) throw Error("Controller stream limit exceeded");
        const info = this.#dependencies.getConnectionInfo();
        if (!info) throw Error("Clash Core is not ready");
        const socket = createWebSocketFactory({ WebSocket: this.#dependencies.WebSocket, ...info })(
            definition.endpoint,
            definition.query
        );
        if (!socket) throw Error("Clash Core is not ready");
        /** @type {ControllerStreamSubscription} */
        const subscription = new ControllerStreamSubscription(
            id,
            socket,
            owner,
            () =>
                this.#streams.get(id) === subscription &&
                this.#owner === owner &&
                this.#dependencies.getMainWindow()?.webContents === owner,
            () => {
                if (this.#streams.get(id) === subscription) this.#streams.delete(id);
            },
            () => {
                if (this.#owner === owner) this.#retireAll();
            }
        );
        this.#streams.set(id, subscription);
    }
    /** @param {number} id */
    #stop(id) {
        const subscription = this.#streams.get(id);
        this.#streams.delete(id);
        subscription?.retire();
    }
    #retireAll() {
        const previous = [...this.#streams.values()];
        this.#streams.clear();
        for (const subscription of previous) subscription.retire();
    }
    close() {
        this.#closed = true;
        this.#retireAll();
    }
}
/** @param {ControllerStreamDependencies & {ipcMain:Pick<import('../../core/native/authorized-ipc').MainIpcTransport,'handle'>}} dependencies */
function registerCoreStreamIpc(dependencies) {
    const streams = new ControllerStreams(dependencies);
    dependencies.ipcMain.handle(IPC_CHANNELS.CLASH_STREAM, (event, operation, request) =>
        streams.execute(event, operation, request)
    );
    if (dependencies.app) registerQuitCleanup(dependencies.app, () => streams.close());
    return streams;
}
module.exports = { registerCoreStreamIpc, ControllerStreams, ControllerStreamSubscription, ControllerStreamPolicy };
