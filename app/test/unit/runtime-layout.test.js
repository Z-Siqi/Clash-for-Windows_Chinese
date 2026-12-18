"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path").posix;
const { pathToFileURL } = require("node:url");
const { resolveRuntimePaths } = require("../../main/src/main/entry/resolve-runtime-paths");

for (const packaged of [false, true]) {
    test(`runtime layout resolves actual ${packaged ? "ASAR" : "development"} entries and browser assets`, async () => {
        const packageRoot = packaged ? "/release/resources/app.asar" : "/repo/app/main";
        const generated = packaged ? `${packageRoot}/generated` : "/isolated/build/generated";
        const staticRoot = packaged ? "/release/resources/static" : `${packageRoot}/static`;
        const exists = new Set([staticRoot]);
        if (packaged) exists.add(`${generated}/renderer/manifest.json`);
        const resolved = await resolveRuntimePaths({
            path,
            pathToFileURL,
            fs: {
                promises: {
                    access: async (value) => {
                        if (!exists.has(value)) throw Error("missing");
                    }
                }
            },
            mainDirname: `${packageRoot}/src/main`,
            resourcesPath: packaged ? "/release/resources" : "/stock/electron/resources",
            buildRoot: "/isolated/build"
        });
        assert.equal(resolved.packageRoot, packageRoot);
        assert.equal(resolved.generatedRoot, generated);
        assert.equal(resolved.staticRoot, staticRoot);
        assert.equal(resolved.dashboardHtmlPath, `${generated}/renderer/index.html`);
        assert.equal(resolved.preloadPath, `${packageRoot}/src/preload/dashboard.js`);
        assert.equal(resolved.speedIndicatorPreloadPath, `${packageRoot}/src/preload/speed-indicator.js`);
        assert.equal(resolved.profileWorkerPath, `${packageRoot}/src/workers/utility/profile-worker.js`);
        assert.equal(resolved.scriptWorkerPath, `${packageRoot}/src/workers/utility/script-worker.js`);
        assert.equal(resolved.dashboardUrl, pathToFileURL(resolved.dashboardHtmlPath).href);
    });
}
