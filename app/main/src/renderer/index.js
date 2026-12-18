// @ts-check
"use strict";

const { startRenderer } = require("./entry/start-renderer");

const metadata = globalThis.__CFW_BOOTSTRAP__;
module.exports = startRenderer({
    processObject: {
        platform: metadata.platform,
        arch: metadata.arch,
        cwd: () => metadata.cwd,
        env: {},
        systemLanguage: metadata.systemLanguage
    },
    electronHost: globalThis.__CFW_HOST__.electron
});
