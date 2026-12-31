// @ts-check
"use strict";

/** @typedef {{time:string,directory:string,url?:unknown,saveOnly?:boolean,refreshOnly?:boolean,matchesDownload?:(digest:string)=>boolean}} ProfileCandidate */
/** @typedef {{matchesFailure:()=>boolean, check:(current:()=>boolean)=>Promise<boolean>|undefined}} ProfileFileReview */
/** @typedef {{phase:"applying"|"applied"|"failed"|"partial"|"unknown"|"unsaved"|"unconfirmed",directory:string,coreRevision?:number,runningTime?:string,pendingTime?:string,pendingRefresh?:"running"|"unconfirmed",message?:string|null,startupTunUnconfirmed?:boolean,wifiTunPending?:boolean,selectionError?:string|null,warnings?:string[],unsavedProxyGroups?:string[],unrestored?:{name:string,now:string,fixed?:boolean}[]}} ProfileActivation */

// A background event may continue an explicit pending selection. Refreshing
// an already running file must not make it the next startup selection.
/** @param {ProfileActivation|null|undefined} status @param {string|undefined} directory @param {number|undefined} coreRevision */
function profileRefreshTarget(status, directory, coreRevision) {
    if (!status || status.phase === "unknown" || status.directory !== directory || status.coreRevision !== coreRevision)
        return;
    const pending = status.phase === "applying";
    const time = pending ? status.pendingTime : status.runningTime;
    if (time) return { time, refreshOnly: !pending || !!status.pendingRefresh };
}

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
module.exports = {
    ProfileRefreshState,
    profileRefreshTarget,
    trackProfileRefresh,
    readStableProfileState,
    waitForProfileRefresh
};
