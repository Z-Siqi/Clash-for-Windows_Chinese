// @ts-check
"use strict";

const path = require("node:path");
const { createRequire } = require("node:module");
const { compileFunction } = require("node:vm");

/** Compiles trusted, host-authorized scripts inside their dedicated utility process.
 * This provides CommonJS loading, not an isolation or security boundary. */
class CommonJsScriptLoader {
    #baseDirectory;
    /** @param {string} [baseDirectory] */
    constructor(baseDirectory = process.cwd()) {
        this.#baseDirectory = path.resolve(baseDirectory);
    }

    /** @param {string} source @param {string} [filename] @returns {unknown} */
    load(source, filename) {
        if (typeof source !== "string") throw new TypeError("Script source must be a string");
        const file = path.resolve(this.#baseDirectory, filename || "cfw-inline-script.js");
        const requireLocal = createRequire(file);
        const module = { exports: /** @type {unknown} */ ({}), filename: file, require: requireLocal };
        const execute = compileFunction(source, ["exports", "require", "module", "__filename", "__dirname"], {
            filename: file
        });
        execute.call(module.exports, module.exports, requireLocal, module, file, path.dirname(file));
        return module.exports;
    }
}

module.exports = { CommonJsScriptLoader };
