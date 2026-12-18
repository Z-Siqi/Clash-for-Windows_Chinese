// @ts-check
"use strict";
const { RuntimePaths } = require("../core/native/runtime-paths");
/** @typedef {import('../core/native/runtime-paths').RuntimePathDependencies} RuntimePathDependencies */
/** @param {RuntimePathDependencies} dependencies */
function resolveRuntimePaths(dependencies) {
    return new RuntimePaths(dependencies).resolve();
}
module.exports = { resolveRuntimePaths };
