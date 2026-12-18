// @ts-check
"use strict";

const { onBeforeUnmount } = require("vue");

// A mounted singleton represents one caller at a time. Replacing or closing
// it settles the previous caller using the same cancellation as the Escape key.
function useDialogRequest() {
    /** @type {{promise:Promise<unknown>,resolve:(value?:unknown)=>void,reject:()=>void}|null} */
    let active = null;
    function reject() {
        active?.reject();
        active = null;
    }
    /** @param {unknown} [value] */
    function resolve(value) {
        active?.resolve(value);
        active = null;
    }
    function beginDialog() {
        reject();
        /** @type {{resolve?:(value?:unknown)=>void,reject?:()=>void}} */
        const entry = {};
        const promise = new Promise((accept, cancel) => {
            entry.resolve = accept;
            entry.reject = cancel;
        });
        if (!entry.resolve || !entry.reject) throw new Error("Missing dialog callbacks");
        active = { promise, resolve: entry.resolve, reject: entry.reject };
        return promise;
    }
    onBeforeUnmount(reject);
    return { beginDialog, resolve, reject, currentDialog: () => active?.promise };
}

module.exports = { useDialogRequest };
