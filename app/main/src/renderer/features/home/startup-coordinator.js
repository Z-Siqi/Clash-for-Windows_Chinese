// @ts-check
"use strict";

/** @typedef {{isInitializing?: boolean, refreshProfile: (options: {initializing: true}) => Promise<unknown>}} StartupHome */
/** @typedef {{preparations: Set<Promise<unknown>>, preparationRevision: number, result: Promise<unknown>, finish: (result: unknown) => void, disposed: boolean}} StartupState */

class StartupCoordinator {
    constructor() {
        /** @type {WeakMap<StartupHome, StartupState>} */
        this.homes = new WeakMap();
    }
    /** @param {StartupHome} home */
    stateFor(home) {
        const existing = this.homes.get(home);
        if (existing) return existing;
        /** @type {(result: unknown) => void} */
        let finish = () => {
            // The Promise constructor below installs its resolver synchronously.
        };
        /** @type {Promise<unknown>} */
        const result = new Promise((resolve) => {
            finish = resolve;
        });
        /** @type {StartupState} */
        const state = { preparations: new Set(), preparationRevision: 0, result, finish, disposed: false };
        this.homes.set(home, state);
        return state;
    }
    /** @param {StartupHome} home */
    result(home) {
        return this.stateFor(home).result;
    }
    /** @param {StartupHome} home @param {unknown} result */
    finish(home, result) {
        this.stateFor(home).finish(result);
    }
    /** @template Result @param {StartupHome} home @param {() => Result | Promise<Result>} action */
    prepare(home, action) {
        const state = this.stateFor(home);
        if (state.disposed) return Promise.resolve(undefined);
        const task = Promise.resolve().then(() => (state.disposed ? undefined : action()));
        if (home.isInitializing) {
            state.preparationRevision++;
            state.preparations.add(task);
            const settled = () => state.preparations.delete(task);
            task.then(settled, settled);
        }
        return task;
    }
    /** @param {StartupHome} home */
    async apply(home) {
        const state = this.stateFor(home);
        let result, revision;
        do {
            if (state.disposed) return undefined;
            while (state.preparations.size) await Promise.allSettled([...state.preparations]);
            if (state.disposed) return undefined;
            revision = state.preparationRevision;
            result = await home.refreshProfile({ initializing: true });
        } while (!state.disposed && state.preparationRevision !== revision);
        if (state.disposed) return undefined;
        state.finish(result);
        return result;
    }
    /** @param {StartupHome} home */
    dispose(home) {
        const state = this.stateFor(home);
        state.disposed = true;
        state.finish({ success: false, message: null });
    }
}
function createStartupCoordinator() {
    return new StartupCoordinator();
}
module.exports = { StartupCoordinator, createStartupCoordinator };
