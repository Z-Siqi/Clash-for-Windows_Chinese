"use strict";
const test = require("node:test"),
    assert = require("node:assert/strict");
const crypto = require("node:crypto"),
    path = require("node:path"),
    vm = require("node:vm");
const { EventEmitter } = require("node:events"),
    { pathToFileURL } = require("node:url");
const { installSandboxedRenderer } = require("../../main/src/main/entry/load-sandboxed-renderer");
const { createAuthorizedIpcMain } = require("../../main/src/main/core/native/authorized-ipc");
const renderer = "globalThis.rendererStarted = globalThis.monacoLoaded;";
const digest = crypto.createHash("sha256").update(renderer).digest("hex");
function source(
    file,
    manifest = { sha256: digest, connectionsWorkerSha256: digest, stylesSha256: digest, htmlSha256: digest }
) {
    if (file.endsWith("manifest.json")) return JSON.stringify(manifest);
    return file.endsWith("monaco.js") ? "globalThis.monacoLoaded = true;" : renderer;
}
function fixture(readFile = async (file) => source(file), { verify = () => true, isolationTimeoutMs } = {}) {
    const loaded = [],
        scripts = [],
        failures = [],
        prompts = [],
        contexts = [];
    const owner = Object.assign(new EventEmitter(), {
        mainFrame: {},
        isDestroyed: () => false,
        async executeJavaScriptInIsolatedWorld(world, items) {
            assert.equal(world, 999);
            const code = items[0].code;
            if (code.includes("__CFW_BOOTSTRAP__")) {
                scripts.push(code);
                return;
            }
            const context = vm.createContext({
                __CFW_HOST__: { rendererSandboxed: true, verified: verify(), electron: { ipcRenderer: {} } }
            });
            contexts.push(context);
            return vm.runInContext(code, context);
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
        isolationTimeoutMs,
        onIsolationFailure: (current) => prompts.push(current),
        logger: { error: (...args) => failures.push(args) }
    });
    return {
        loader,
        owner,
        loaded,
        scripts,
        failures,
        prompts,
        contexts,
        load: () => owner.listeners("dom-ready")[0]()
    };
}
test("sandbox loader asynchronously reads only fixed integrity-checked assets and injects Monaco before the renderer", async () => {
    const f = fixture();
    await f.load();
    assert.equal(f.loaded.length, 6);
    assert.equal(f.scripts.length, 1);
    const context = f.contexts[0];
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
        await new Promise(setImmediate);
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
    await new Promise(setImmediate);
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

test("the dashboard refuses invalid, rejected and missing verification results without loading business assets", async () => {
    for (const verify of [
        () => false,
        () => undefined,
        () => 1,
        () => Promise.reject(Error("private diagnostic")),
        () => new Promise(() => {})
    ]) {
        const f = fixture(undefined, { verify, isolationTimeoutMs: 15 });
        await f.load();
        assert.deepEqual(f.loaded, []);
        assert.deepEqual(f.scripts, []);
        assert.deepEqual(f.failures, [["CFW_DASHBOARD_ISOLATION_UNVERIFIED"]]);
        assert.equal(f.loader.authorizes(f.owner), false);
        assert.equal(f.prompts.length, 1);
        assert.equal(f.prompts[0](), true);
        f.owner.emit("did-start-navigation", { isSameDocument: false, isMainFrame: true });
        assert.equal(f.prompts[0](), false);
        f.loader.close();
    }
});

test("dashboard IPC starts only for the verified document and is revoked before a replacement can respond", async () => {
    const checks = [];
    const f = fixture(undefined, { verify: () => new Promise((resolve) => checks.push(resolve)) });
    const handles = new Map(),
        listeners = new Map();
    let calls = 0;
    const ipc = createAuthorizedIpcMain({
        ipcMain: { handle: (name, fn) => handles.set(name, fn), on: (name, fn) => listeners.set(name, fn) },
        getMainWindow: () => (f.loader.authorizes(f.owner) ? { webContents: f.owner } : undefined)
    });
    ipc.handle("window-control", () => calls++);
    ipc.on("show-notification", () => calls++);
    const event = { sender: f.owner, senderFrame: f.owner.mainFrame };
    function denied() {
        const count = calls;
        assert.throws(() => handles.get("window-control")(event, "show"), /Unauthorized/);
        listeners.get("show-notification")(event, {});
        assert.equal(calls, count);
    }
    denied();
    const first = f.load();
    denied();
    checks.shift()(true);
    await first;
    handles.get("window-control")(event, "show");
    listeners.get("show-notification")(event, {});
    assert.equal(calls, 2);
    assert.equal(f.loader.authorizes({ mainFrame: event.senderFrame }), false);
    f.owner.emit("did-start-navigation", { isSameDocument: true, isMainFrame: true });
    f.owner.emit("did-start-navigation", { isSameDocument: false, isMainFrame: false });
    assert.equal(f.loader.authorizes(f.owner), true);
    f.owner.emit("did-start-navigation", { isSameDocument: false, isMainFrame: true });
    denied();
    const obsolete = f.load();
    f.owner.emit("did-start-navigation", {}, "file:///fixture", false, true);
    const current = f.load();
    checks.shift()(true);
    await obsolete;
    denied();
    assert.equal(f.scripts.length, 1);
    checks.shift()(true);
    await current;
    assert.equal(f.scripts.length, 2);
    assert.equal(f.loader.authorizes(f.owner), true);
    assert.throws(() => vm.runInContext(f.scripts[0], f.contexts.at(-1)), /retired/);
    assert.equal(f.contexts.at(-1).__CFW_BOOTSTRAP__, undefined);
    f.owner.emit("render-process-gone");
    denied();
    f.loader.close();
});
