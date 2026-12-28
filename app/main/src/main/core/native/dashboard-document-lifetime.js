// @ts-check
"use strict";
/** @typedef {{on?:(name:string,listener:(...args:unknown[])=>void)=>unknown,removeListener?:(name:string,listener:(...args:unknown[])=>void)=>unknown}} DocumentOwner */

/** Observes document replacement without treating SPA routes or subframes as teardown. */
class DashboardDocumentLifetime {
    #owner;
    #retired;
    #disposed = false;
    #generation = 0;
    /** @param {DocumentOwner} owner @param {()=>void} retired */
    constructor(owner, retired) {
        this.#owner = owner;
        this.#retired = retired;
        // Electron emits did-start-loading for same-document hash routing too.
        owner.on?.("did-start-navigation", this.#navigation);
        owner.on?.("render-process-gone", this.#retire);
        owner.on?.("destroyed", this.#destroy);
    }
    /** @param {...unknown} args */
    #navigation = (...args) => {
        const [details] = args;
        // Electron 44 supplies details and the deprecated positional flags.
        const replacement =
            details &&
            typeof details === "object" &&
            "isSameDocument" in details &&
            details.isSameDocument === false &&
            "isMainFrame" in details &&
            details.isMainFrame === true;
        if (replacement || (args[2] === false && args[3] === true)) this.#retire();
    };
    #retire = () => {
        if (this.#disposed) return;
        this.#generation++;
        this.#retired();
    };
    get generation() {
        return this.#generation;
    }
    #destroy = () => {
        try {
            this.#retire();
        } finally {
            this.dispose();
        }
    };
    dispose() {
        if (this.#disposed) return;
        this.#disposed = true;
        this.#owner.removeListener?.("did-start-navigation", this.#navigation);
        this.#owner.removeListener?.("render-process-gone", this.#retire);
        this.#owner.removeListener?.("destroyed", this.#destroy);
    }
}
module.exports = { DashboardDocumentLifetime };
