// @ts-check
"use strict";

/** @typedef {{now:()=>number,setTimeout:(callback:()=>void,delay:number)=>ReturnType<typeof setTimeout>,clearTimeout:(timer:ReturnType<typeof setTimeout>)=>void}} ScriptClock */

/** Owns a single reservation, measured deadline and exactly one completion. */
class UserScriptJob {
    #clock;
    #timer;
    #deadline;
    #settled = false;
    /** @type {(value:unknown)=>void} */
    #resolve = () => {
        /* Replaced synchronously by the Promise constructor. */
    };
    /** @type {(error:Error)=>void} */
    #reject = () => {
        /* Replaced synchronously by the Promise constructor. */
    };
    /** @type {import('./register-user-script-ipc').ScriptWorker|undefined} */
    worker;
    showNotifications = false;
    /** @param {number} id @param {import('./register-user-script-ipc').ScriptWindow} window @param {ScriptClock} clock @param {()=>void} expire */
    constructor(id, window, clock, expire) {
        this.id = id;
        this.window = window;
        this.frame = window.webContents.mainFrame;
        this.#clock = clock;
        this.#deadline = clock.now() + 30000;
        this.promise = new Promise((resolve, reject) => {
            this.#resolve = resolve;
            this.#reject = reject;
        });
        this.#timer = clock.setTimeout(expire, 30000);
    }
    get pending() {
        return !this.#settled;
    }
    get expired() {
        return this.#clock.now() >= this.#deadline;
    }
    /** @param {unknown} value */
    resolve(value) {
        if (this.#finish()) this.#resolve(value);
    }
    /** @param {Error} error */
    reject(error) {
        if (this.#finish()) this.#reject(error);
    }
    #finish() {
        if (this.#settled) return false;
        this.#settled = true;
        this.#clock.clearTimeout(this.#timer);
        return true;
    }
}
module.exports = { UserScriptJob };
