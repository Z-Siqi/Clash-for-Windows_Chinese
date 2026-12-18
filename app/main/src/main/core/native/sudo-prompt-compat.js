// @ts-check
"use strict";
/** @typedef {{isObject?:unknown,isFunction?:unknown}} CompatibilityUtilities */
/** @typedef {(command:string,options:{name:string},callback:(error:Error|null,stdout?:string|Buffer,stderr?:string|Buffer)=>void)=>unknown} ElevationExec */
/** @typedef {{sudoPrompt:{exec:ElevationExec},util:CompatibilityUtilities}} ElevationCompatibilityDependencies */

/** Owns temporary legacy util methods only during synchronous vendor validation. */
class NodeUtilCompatibilityScope {
    #util;
    #descriptors;
    #released = false;
    /** @param {CompatibilityUtilities} util */
    constructor(util) {
        this.#util = util;
        this.#descriptors = {
            isObject: Object.getOwnPropertyDescriptor(util, "isObject"),
            isFunction: Object.getOwnPropertyDescriptor(util, "isFunction")
        };
        // @vscode/sudo-prompt 9.3.1 validates through APIs removed in Electron 44.
        try {
            if (typeof util.isObject !== "function")
                util.isObject = (/** @type {unknown} */ value) => value !== null && typeof value === "object";
            if (typeof util.isFunction !== "function")
                util.isFunction = (/** @type {unknown} */ value) => typeof value === "function";
        } catch (error) {
            this.release();
            throw error;
        }
    }
    release() {
        if (this.#released) return;
        this.#released = true;
        for (const name of /** @type {const} */ (["isObject", "isFunction"])) {
            const descriptor = this.#descriptors[name];
            if (descriptor) Object.defineProperty(this.#util, name, descriptor);
            else delete this.#util[name];
        }
    }
}

/** Adapts the pinned elevation API without leaving compatibility methods globally installed. */
class SudoPromptCompatibility {
    #dependencies;
    /** @param {ElevationCompatibilityDependencies} dependencies */
    constructor(dependencies) {
        const { sudoPrompt, util } = dependencies;
        if (!sudoPrompt || typeof sudoPrompt.exec !== "function") throw TypeError("sudo-prompt must expose exec()");
        if (!util || (typeof util !== "object" && typeof util !== "function"))
            throw TypeError("Node util module is required");
        this.#dependencies = dependencies;
    }
    /** @type {ElevationExec} */
    exec = (command, options, callback) => {
        const scope = new NodeUtilCompatibilityScope(this.#dependencies.util);
        try {
            return this.#dependencies.sudoPrompt.exec(command, options, callback);
        } finally {
            scope.release();
        }
    };
}
/** @param {ElevationCompatibilityDependencies} dependencies */
function createSudoPromptCompat(dependencies) {
    return new SudoPromptCompatibility(dependencies);
}
module.exports = { createSudoPromptCompat, SudoPromptCompatibility, NodeUtilCompatibilityScope };
