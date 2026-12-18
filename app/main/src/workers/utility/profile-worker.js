// @ts-check
"use strict";

const { createProfileWorkerRuntime } = require("./features/profiles/profile-worker-runtime");
const { createTranslator } = require("../../shared/core/i18n/language");
const lodash = require("lodash");
const { CommonJsScriptLoader } = require("./core/runtime/commonjs-script-loader");
const scriptLoader = new CommonJsScriptLoader();

createProfileWorkerRuntime({
    parentPort: process.parentPort,
    createLanguage: createTranslator,
    parserDependencies: {
        axios: /** @type {Pick<import("axios").AxiosInstance,"get">} */ (/** @type {unknown} */ (require("axios"))),
        fs: require("fs"),
        path: require("path"),
        yaml: require("yaml"),
        cloneDeep: lodash.cloneDeep,
        reduce: lodash.reduce,
        shuffle: lodash.shuffle,
        compileScript: (/** @type {string} */ source, /** @type {string|undefined} */ filename) =>
            scriptLoader.load(source, filename),
        Console: require("console").Console,
        diff3Merge: require("node-diff3").merge,
        parseContentDisposition: require("content-disposition").parse,
        HttpsProxyAgent: require("hpagent").HttpsProxyAgent,
        createProfileTime: () => `${Date.now()}-${require("crypto").randomUUID()}.yml`
    }
});
