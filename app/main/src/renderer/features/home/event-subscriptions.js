// @ts-check
"use strict";

/** @typedef {import("../../../shared/core/ipc/contracts").IpcChannel} IpcChannel */
/** @typedef {import("../../../shared/core/ipc/contracts").IpcListener & {cancel?: () => void}} HomeIpcListener */
/** @typedef {(...args: unknown[]) => unknown} ShortcutHandler */
/**
 * @typedef {object} HomeEventSubscriptionDependencies
 * @property {Pick<import("../../../shared/core/ipc/contracts").RendererIpc, "on" | "removeListener">} ipcRenderer
 * @property {{bind: (keys: string | string[], handler: (...args:unknown[])=>void, event?: string) => unknown, unbind: (keys: string | string[], event?: string) => unknown}} mousetrap
 * @property {Pick<Window, "addEventListener" | "removeEventListener">} window
 * @property {(error: unknown) => void} [onError]
 */

// A mounted Home owns background timers independently of the visibility-paused
// page scheduler. Closing the owner retires queued callbacks and all listeners.
class HomeEventSubscriptions {
    /** @param {HomeEventSubscriptionDependencies} dependencies */
    constructor({
        ipcRenderer,
        mousetrap,
        window,
        onError = () => {
            /* Diagnostics are optional for a disposed renderer. */
        }
    }) {
        this.ipc = ipcRenderer;
        this.shortcuts = mousetrap;
        this.window = window;
        this.onError = onError;
        /** @type {Array<() => void>} */
        this.cleanup = [];
        this.closed = false;
    }
    /** @param {unknown} error */
    report(error) {
        try {
            this.onError(error);
        } catch (_error) {
            /* A failed diagnostic cannot interrupt cleanup. */
        }
    }
    /** @param {() => unknown} action */
    dispatch(action) {
        if (this.closed) return undefined;
        try {
            const result = action();
            Promise.resolve(result).catch((error) => {
                if (!this.closed) this.report(error);
            });
            return result;
        } catch (error) {
            this.report(error);
            return undefined;
        }
    }
    /** @param {() => (() => void)} start */
    track(start) {
        if (!this.closed) this.cleanup.push(start());
    }
    /** @param {IpcChannel} channel @param {HomeIpcListener} handler */
    on(channel, handler) {
        /** @type {HomeIpcListener} */
        const receive = (event, ...args) => {
            this.dispatch(() => handler(event, ...args));
        };
        this.track(() => {
            this.ipc.on(channel, receive);
            return () => {
                try {
                    this.ipc.removeListener(channel, receive);
                } finally {
                    handler.cancel?.();
                }
            };
        });
    }
    /** @param {(event: Event) => unknown} handler */
    online(handler) {
        const receive = (/** @type {Event} */ event) => {
            this.dispatch(() => handler(event));
        };
        this.track(() => {
            this.window.addEventListener("online", receive);
            return () => this.window.removeEventListener("online", receive);
        });
    }
    /** @param {string | string[]} keys @param {ShortcutHandler} handler @param {string} [event] */
    bind(keys, handler, event) {
        this.track(() => {
            this.shortcuts.bind(keys, (...args) => this.dispatch(() => handler(...args)), event);
            return () => {
                this.shortcuts.unbind(keys, event);
            };
        });
    }
    /** @param {() => unknown} handler @param {number} delay */
    interval(handler, delay) {
        this.track(() => {
            const token = setInterval(() => {
                this.dispatch(handler);
            }, delay);
            return () => clearInterval(token);
        });
    }
    /** @param {() => unknown} handler @param {number} delay */
    timeout(handler, delay) {
        this.track(() => {
            const token = setTimeout(() => {
                this.dispatch(handler);
            }, delay);
            return () => clearTimeout(token);
        });
    }
    close() {
        if (this.closed) return;
        this.closed = true;
        for (const stop of this.cleanup.splice(0)) {
            try {
                stop();
            } catch (error) {
                this.report(error);
            }
        }
    }
}
/** @param {HomeEventSubscriptionDependencies} dependencies */
function createHomeEventSubscriptions(dependencies) {
    return new HomeEventSubscriptions(dependencies);
}
module.exports = { HomeEventSubscriptions, createHomeEventSubscriptions };
