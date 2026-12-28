// @ts-check
"use strict";

/** @typedef {{once?:(event:"will-quit",fn:()=>void)=>unknown,on?:(event:"will-quit",fn:()=>void)=>unknown,
 * removeListener?:(event:"will-quit",fn:()=>void)=>unknown,listeners?:(event:"will-quit")=>unknown[]}} QuitOwner */
/** @type {WeakMap<QuitOwner, {last?:{run:()=>void, callbacks:(()=>void)[]}}>} */
const installing = new WeakMap();

/** Share only during this synchronous installation. A listener added during
 * shutdown belongs to the next event, even if a later group hasn't run yet.
 * @template T @param {QuitOwner} app @param {()=>T} install @returns {T} */
function groupQuitCleanups(app, install) {
    if (installing.has(app)) return install();
    installing.set(app, {});
    try {
        return install();
    } finally {
        installing.delete(app);
    }
}

/**
 * Group adjacent, synchronous cleanup hooks installed during startup. Keep
 * async handlers and anything that can veto a quit directly on Electron.
 * @param {QuitOwner} app @param {()=>void} cleanup
 */
function registerQuitCleanup(app, cleanup) {
    if (!app.once) throw new TypeError("Application quit events are required");
    const scope = installing.get(app);
    if (!scope || !app.listeners || !app.on || !app.removeListener) {
        app.once("will-quit", cleanup);
        return;
    }
    const last = scope.last;
    if (last && app.listeners("will-quit").at(-1) === last.run) {
        last.callbacks.push(cleanup);
        return;
    }
    const callbacks = [cleanup];
    function run() {
        // Consume before invoking, like once(). A nested quit must not repeat
        // a callback. If it throws, later hooks still own their original slot.
        while (callbacks.length) {
            const next = callbacks.shift();
            if (!callbacks.length) app.removeListener?.("will-quit", run);
            next?.();
        }
    }
    app.on("will-quit", run);
    scope.last = { run, callbacks };
}

module.exports = { groupQuitCleanups, registerQuitCleanup };
