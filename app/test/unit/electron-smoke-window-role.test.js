"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { fixtureWindowRole } = require("../fixtures/electron-security-smoke/runtime-resources");
const { createFixturePolicy } = require("../fixtures/electron-security-smoke/fixture-policy");

function windowWith(preload, url) {
    return { webContents: { getLastWebPreferences: () => ({ preload }), getURL: () => url } };
}

test("guarded UI audit classifies the owned temporary indicator by preload rather than its shell filename", () => {
    for (const root of [path.resolve("source/main"), path.resolve("package/resources/app.asar")]) {
        const resources = {
            preloadPath: path.join(root, "src/preload/dashboard.js"),
            speedIndicatorPreloadPath: path.join(root, "src/preload/speed-indicator.js")
        };
        assert.equal(
            fixtureWindowRole(windowWith(resources.preloadPath, "file:///generated/renderer/index.html"), resources),
            "dashboard"
        );
        assert.equal(
            fixtureWindowRole(
                windowWith(resources.speedIndicatorPreloadPath, "file:///temporary/cfw-speed-owned/indicator.html"),
                resources
            ),
            "indicator"
        );
        assert.equal(
            fixtureWindowRole(
                windowWith(resources.speedIndicatorPreloadPath, "file:///legacy/cfw-sub.html"),
                resources
            ),
            "indicator"
        );
        assert.equal(
            fixtureWindowRole(windowWith(path.join(root, "foreign.js"), "file:///temporary/cfw-sub.html"), resources),
            "other"
        );
    }
});

test("closed and unrelated windows cannot enter the primary dashboard probe", () => {
    const closed = {
        webContents: {
            getLastWebPreferences() {
                throw Error("closed");
            }
        }
    };
    assert.equal(fixtureWindowRole(closed, {}), "other");
    assert.equal(fixtureWindowRole(windowWith(undefined, "file:///index.html"), {}), "other");
});

test("fixture-owned constructor registry identifies both roles when Electron omits preload preferences", () => {
    class NativeWindow {
        constructor(options) {
            this.options = options;
            this.webContents = { getLastWebPreferences: () => ({ sandbox: true }) };
        }
    }
    const applicationRoot = path.resolve("packaged/resources/app.asar");
    const policy = createFixturePolicy({
        electron: { app: {}, BrowserWindow: NativeWindow, utilityProcess: { fork() {} } },
        fs: require("node:fs"),
        path,
        temporaryRoot: path.resolve("isolated-temporary"),
        applicationRoot
    });
    const resources = {
        preloadPath: path.join(applicationRoot, "src/preload/dashboard.js"),
        speedIndicatorPreloadPath: path.join(applicationRoot, "src/preload/speed-indicator.js")
    };
    const options = { webPreferences: { preload: resources.preloadPath, sandbox: true, contextIsolation: true } };
    const dashboard = new policy.adapter.BrowserWindow(options);
    assert.ok(dashboard instanceof NativeWindow);
    assert.equal(dashboard.options, options);
    assert.equal(fixtureWindowRole(dashboard, resources, policy.getWindowPreload), "dashboard");
    const indicator = new policy.adapter.BrowserWindow({
        webPreferences: { preload: resources.speedIndicatorPreloadPath }
    });
    assert.equal(fixtureWindowRole(indicator, resources, policy.getWindowPreload), "indicator");
    assert.throws(
        () => new policy.adapter.BrowserWindow({ webPreferences: { preload: path.resolve("foreign.js") } }),
        /unknown window preload/
    );
    assert.equal(fixtureWindowRole(new NativeWindow(options), resources, policy.getWindowPreload), "other");
});
