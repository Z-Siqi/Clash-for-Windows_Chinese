// @ts-check
"use strict";

/** Coordinates snapshots with the refresh queue for each controller client. */
class ProfileRefreshState {
    /** @type {WeakMap<object,Promise<unknown>>} */
    #refreshes = new WeakMap();
    /** @param {object} api @param {Promise<unknown>} promise */
    track(api, promise) {
        // Callers observe the original promise; retain it without an unhandled rejection.
        this.#refreshes.set(
            api,
            promise.catch(() => {
                /* The original refresh promise retains its caller-visible failure. */
            })
        );
    }
    /** @template T @param {object} api @param {()=>T|Promise<T>} read @returns {Promise<T>} */
    async readStable(api, read) {
        for (;;) {
            const refresh = this.#refreshes.get(api);
            if (refresh) await refresh;
            if (refresh !== this.#refreshes.get(api)) continue;
            const value = await read();
            // A reload may start while controller responses are in flight.
            if (refresh === this.#refreshes.get(api)) return value;
        }
    }
    /** @param {object} api */
    wait(api) {
        return this.readStable(api, () => this.#refreshes.get(api));
    }
}
const state = new ProfileRefreshState();
/** @param {object} api @param {Promise<unknown>} promise */
function trackProfileRefresh(api, promise) {
    return state.track(api, promise);
}
/** @template T @param {object} api @param {()=>T|Promise<T>} read */
function readStableProfileState(api, read) {
    return state.readStable(api, read);
}
/** @param {object} api */
function waitForProfileRefresh(api) {
    return state.wait(api);
}
module.exports = { ProfileRefreshState, trackProfileRefresh, readStableProfileState, waitForProfileRefresh };
