// @ts-check
"use strict";

const { toRaw } = require("vue");
const { IPC_DEFINITIONS, assertChannel, assertIpcMessage } = require("../../../shared/core/ipc/contracts");

/** @typedef {import("../../../shared/core/ipc/contracts").IpcChannel} IpcChannel */
/** @typedef {import("../../../shared/core/ipc/contracts").IpcListener} IpcListener */
/** @typedef {{channel: IpcChannel, callback: IpcListener, receive: IpcListener}} Subscription */

// Electron cannot structured-clone Vue proxies, including proxies nested in an
// otherwise plain request. Preserve binary data and other native IPC values.
/** @param {unknown} value @param {WeakMap<object, object>} [seen] @returns {unknown} */
function plainPayload(value, seen = new WeakMap()) {
    if (value === null || typeof value !== "object") return value;
    const raw = toRaw(value);
    const prototype = Object.getPrototypeOf(raw);
    if (!Array.isArray(raw) && prototype !== Object.prototype && prototype !== null) return raw;
    if (seen.has(raw)) return seen.get(raw);
    const result = Array.isArray(raw) ? new Array(raw.length) : Object.create(prototype);
    seen.set(raw, result);
    const fields = /** @type {Record<string, unknown>} */ (raw);
    for (const key of Object.keys(raw))
        Object.defineProperty(result, key, {
            value: plainPayload(fields[key], seen),
            enumerable: true,
            writable: true,
            configurable: true
        });
    return result;
}

class IpcTransport {
    #ipc;
    /** @type {Set<Subscription>} */
    #listeners = new Set();
    #closed = false;

    /** @param {import("../../../shared/core/ipc/contracts").RendererIpc} ipc */
    constructor(ipc) {
        this.#ipc = ipc;
        this.invoke = this.invoke.bind(this);
        this.send = this.send.bind(this);
        this.on = this.on.bind(this);
        this.removeListener = this.removeListener.bind(this);
        this.dispose = this.dispose.bind(this);
    }

    /** @param {import("../../../shared/core/ipc/contracts").RequestMethod} method @param {IpcChannel} channel @param {unknown[]} args */
    #dispatch(method, channel, args) {
        if (this.#closed) throw new Error("Renderer application has been unmounted");
        const payload = args.map((value) => plainPayload(value));
        assertIpcMessage(channel, method, payload);
        return this.#ipc[method](channel, ...payload);
    }

    /** @param {IpcChannel} channel @param {...unknown} args */
    async invoke(channel, ...args) {
        return this.#dispatch("invoke", channel, args);
    }
    /** @param {IpcChannel} channel @param {...unknown} args */
    send(channel, ...args) {
        return this.#dispatch("send", channel, args);
    }

    /** @param {IpcChannel} channel @param {IpcListener} callback */
    on(channel, callback) {
        if (this.#closed) return;
        assertChannel(channel);
        if (!IPC_DEFINITIONS[channel].event) throw new Error("IPC channel has no renderer event");
        const subscription = {
            channel,
            callback,
            receive: /** @type {IpcListener} */ (
                (event, ...args) => {
                    if (!this.#listeners.has(subscription)) return;
                    try {
                        assertIpcMessage(channel, "event", args);
                    } catch (_invalid) {
                        return; /* Malformed host events must not invoke application callbacks. */
                    }
                    callback(event, ...args);
                }
            )
        };
        this.#listeners.add(subscription);
        this.#ipc.on(channel, subscription.receive);
    }

    /** @param {Subscription} subscription */
    #remove(subscription) {
        this.#listeners.delete(subscription);
        this.#ipc.removeListener(subscription.channel, subscription.receive);
    }

    /** @param {IpcChannel} channel @param {IpcListener} callback */
    removeListener(channel, callback) {
        assertChannel(channel);
        for (const entry of this.#listeners) {
            if (entry.channel === channel && entry.callback === callback) this.#remove(entry);
        }
    }

    dispose() {
        this.#closed = true;
        for (const entry of this.#listeners) this.#remove(entry);
    }
}

/** @param {import("../../../shared/core/ipc/contracts").RendererIpc} ipc */
function createIpcTransport(ipc) {
    return new IpcTransport(ipc);
}

module.exports = { IpcTransport, createIpcTransport, plainPayload };
