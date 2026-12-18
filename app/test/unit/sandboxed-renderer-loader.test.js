"use strict";
const test = require("node:test"),
    assert = require("node:assert/strict");
const crypto = require("node:crypto"),
    path = require("node:path"),
    vm = require("node:vm");
const { EventEmitter } = require("node:events"),
    { pathToFileURL } = require("node:url");
const { installSandboxedRenderer } = require("../../main/src/main/entry/load-sandboxed-renderer");
const renderer = "globalThis.rendererStarted = globalThis.monacoLoaded;";
const digest = crypto.createHash("sha256").update(renderer).digest("hex");
function source(
    file,
    manifest = { sha256: digest, connectionsWorkerSha256: digest, stylesSha256: digest, htmlSha256: digest }
) {
    if (file.endsWith("manifest.json")) return JSON.stringify(manifest);
    return file.endsWith("monaco.js") ? "globalThis.monacoLoaded = true;" : renderer;
}
function fixture(readFile = async (file) => source(file)) {
    const loaded = [],
        scripts = [],
        failures = [];
    const owner = Object.assign(new EventEmitter(), {
        mainFrame: {},
        isDestroyed: () => false,
        async executeJavaScriptInIsolatedWorld(world, items) {
            assert.equal(world, 999);
            scripts.push(items[0].code);
        }
    });
    const loader = installSandboxedRenderer({
        window: { webContents: owner },
        fs: {
            promises: {
                readFile: async (file) => {
                    loaded.push(file);
                    return readFile(file);
                }
            }
        },
        path: path.posix,
        crypto,
        pathToFileURL,
        generatedRoot: "/fixture/generated",
        staticRoot: "/fixture/static",
        platform: "linux",
        arch: "x64",
        cwd: "/fixture",
        systemLanguage: "zh-Hans-CN",
        logger: { error: (...args) => failures.push(args) }
    });
    return { loader, owner, loaded, scripts, failures, load: () => owner.listeners("dom-ready")[0]() };
}
test("sandbox loader asynchronously reads only fixed integrity-checked assets and injects Monaco before the renderer", async () => {
    const f = fixture();
    await f.load();
    assert.equal(f.loaded.length, 6);
    assert.equal(f.scripts.length, 1);
    const context = vm.createContext({});
    vm.runInContext(f.scripts[0], context);
    assert.equal(context.rendererStarted, true);
    assert.equal(context.__CFW_BOOTSTRAP__.platform, "linux");
    assert.equal(context.__CFW_BOOTSTRAP__.systemLanguage, "zh-Hans-CN");
    assert.equal(
        context.__CFW_BOOTSTRAP__.connectionsWorker,
        pathToFileURL("/fixture/generated/renderer/connections-worker.js").href
    );
    assert.equal(context.__CFW_RENDERER_ASSET_BASE__, pathToFileURL("/fixture/generated/renderer/").href);
    assert.equal(context.__static, "/fixture/static");
    assert.equal(context.require, undefined);
    f.loader.close();
});
test("sandbox loader rejects missing integrity metadata and each changed renderer asset before execution", async () => {
    for (const invalid of [
        "missing-css",
        "missing-html",
        "renderer.js",
        "connections-worker.js",
        "styles.css",
        "index.html"
    ]) {
        const manifest = { sha256: digest, connectionsWorkerSha256: digest, stylesSha256: digest, htmlSha256: digest };
        if (invalid === "missing-css") delete manifest.stylesSha256;
        if (invalid === "missing-html") delete manifest.htmlSha256;
        const f = fixture(async (file) => (file.endsWith(invalid) ? "changed" : source(file, manifest)));
        await f.load();
        assert.equal(f.scripts.length, 0, invalid);
        assert.deepEqual(f.failures, [["CFW_RENDERER_ASSETS_UNAVAILABLE"]]);
        f.loader.close();
    }
});
test("asynchronous bootstrap survives route navigation and retires snapshots on reload or frame replacement", async () => {
    for (const change of ["route", "reload", "frame"]) {
        let complete,
            first = true;
        const gate = new Promise((resolve) => {
            complete = resolve;
        });
        const f = fixture(async (file) => {
            if (first && file.endsWith("renderer.js")) {
                first = false;
                return gate;
            }
            return source(file);
        });
        const previous = f.load();
        if (change === "frame") f.owner.mainFrame = {};
        else f.owner.emit("did-start-navigation", {}, "file:///dashboard#/general", change === "route", true);
        if (change !== "route") await f.load();
        complete(renderer);
        await previous;
        assert.equal(f.scripts.length, 1, change);
        f.loader.close();
    }
});
test("closing the loader releases document listeners and prevents late IO from executing or exposing diagnostics", async () => {
    let complete;
    const gate = new Promise((resolve) => {
        complete = resolve;
    });
    const f = fixture(async (file) => (file.endsWith("renderer.js") ? gate : source(file)));
    const loading = f.load();
    f.loader.close();
    f.loader.close();
    complete(renderer);
    await loading;
    assert.equal(f.scripts.length, 0);
    assert.equal(f.owner.listenerCount("dom-ready"), 0);
    assert.equal(f.owner.listenerCount("did-start-navigation"), 0);
    assert.deepEqual(f.failures, []);
    const failing = fixture(async () => {
        throw Error("private native path and diagnostic");
    });
    await failing.load();
    assert.deepEqual(failing.failures, [["CFW_RENDERER_ASSETS_UNAVAILABLE"]]);
    failing.loader.close();
});
