// @ts-check
"use strict";

/** Guards dialog continuations against navigation and core or directory changes. */
class GeneralPageSession {
    #generation = 0;
    #retired = false;
    // A cached view keeps its own prompt lock until that prompt settles.
    openingDashboard = false;
    /** @param {{settings:{proxyCore:string},clashPath:string}} view */
    constructor(view) {
        this.view = view;
    }
    resume() {
        this.#retired = false;
        this.#generation++;
    }
    invalidate() {
        this.#generation++;
    }
    retire() {
        this.#retired = true;
        this.invalidate();
    }
    capture() {
        const generation = this.#generation;
        const core = this.view.settings?.proxyCore;
        const directory = this.view.clashPath;
        return () =>
            !this.#retired &&
            generation === this.#generation &&
            core === this.view.settings?.proxyCore &&
            directory === this.view.clashPath;
    }
}
module.exports = { GeneralPageSession };
