// @ts-check
"use strict";
const { SandboxedRendererLoader } = require("../core/native/sandboxed-renderer");
/** @param {import('../core/native/sandboxed-renderer').SandboxedRendererDependencies} dependencies */
function installSandboxedRenderer(dependencies) {
    return new SandboxedRendererLoader(dependencies);
}
module.exports = { installSandboxedRenderer };
