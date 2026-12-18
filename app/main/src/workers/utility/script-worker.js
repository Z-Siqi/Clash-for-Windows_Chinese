// @ts-check
"use strict";

const { createScriptWorkerRuntime } = require("./features/scripts/script-worker-runtime");
const { CommonJsScriptLoader } = require("./core/runtime/commonjs-script-loader");
const scriptLoader = new CommonJsScriptLoader();

createScriptWorkerRuntime({
    parentPort: process.parentPort,
    axios: /** @type {typeof import("axios").default} */ (/** @type {unknown} */ (require("axios"))),
    yaml: require("yaml"),
    fs: require("original-fs"),
    Console: require("console").Console,
    compileScript: (/** @type {string} */ source, /** @type {string|undefined} */ filename) =>
        scriptLoader.load(source, filename)
});
