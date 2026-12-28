"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { PassThrough } = require("node:stream");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const { tmpdir } = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const { compileFunction } = require("node:vm");
const { createAuthorizedIpcMain } = require("../../main/src/main/core/native/authorized-ipc");
const { groupQuitCleanups, registerQuitCleanup } = require("../../main/src/main/core/native/quit-cleanup");

const entry = require.resolve("../../main/src/main/entry/register-application-capabilities");
const load = createRequire(entry);
const registerHost = compileFunction(fs.readFileSync(entry, "utf8"), ["module", "require"], { filename: entry });

function register(t, hasApi, hasFiles, { spawn, createWriteStream, getConnectionInfo = () => ({}) } = {}) {
    const host = { exports: {} };
    // Loading Electron under Node can start its installer. The optional core
    // test also keeps both output streams and the log sink entirely in memory.
    registerHost(host, (name) => {
        if (name === "electron") return {};
        if (name === "child_process" && spawn) return { spawn };
        if (name === "fs" && createWriteStream) return { ...fs, createWriteStream };
        return load(name);
    });
    const directory = fs.mkdtempSync(path.join(tmpdir(), "host-capabilities-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const requests = new Map(),
        events = new Set(),
        external = [];
    const ipcMain = {
        handle(name, handler) {
            assert.equal(requests.has(name), false, name);
            requests.set(name, handler);
        },
        on(name) {
            assert.equal(events.has(name), false, name);
            events.add(name);
        }
    };
    const dashboard = { webContents: Object.assign(new EventEmitter(), { mainFrame: {}, isDestroyed: () => false }) };
    const getMainWindow = () => dashboard;
    const app = Object.assign(new EventEmitter(), {
        isPackaged: true,
        getPath: () => directory,
        getName: () => "fixture"
    });
    const nativeTheme = new EventEmitter();
    host.exports.registerApplicationCapabilities({
        ipcMain: createAuthorizedIpcMain({ ipcMain, getMainWindow }),
        getMainWindow,
        app,
        nativeTheme,
        shell: { openExternal: (url) => external.push(url) },
        clashClientRegistry: { getConnectionInfo },
        clashApi: hasApi ? {} : undefined,
        staticRoot: hasFiles ? directory : undefined
    });
    return { requests, events, external, dashboard, directory, app, nativeTheme };
}

test("the full host registers shutdown owners within the native limit and releases them on quit", (t) => {
    const { app, nativeTheme } = register(t, true, true);
    assert.equal(app.getMaxListeners(), EventEmitter.defaultMaxListeners);
    assert.ok(app.listenerCount("will-quit") <= app.getMaxListeners());
    assert.equal(nativeTheme.listenerCount("updated"), 1);
    app.emit("will-quit");
    assert.equal(nativeTheme.listenerCount("updated"), 0);
    assert.equal(app.listenerCount("will-quit"), 1, "only the core quit coordinator remains");
});

test("startup cleanups keep their position around native listeners and run once even if quit is vetoed", () => {
    const app = new EventEmitter();
    const other = new EventEmitter();
    const order = [];
    const event = { preventDefault: () => order.push("veto") };
    groupQuitCleanups(app, () => {
        registerQuitCleanup(app, () => order.push("first"));
        registerQuitCleanup(app, () => order.push("second"));
        app.on("will-quit", (e) => e.preventDefault());
        registerQuitCleanup(app, () => order.push("third"));
        app.once("will-quit", () => order.push("native"));
        registerQuitCleanup(app, () => order.push("fourth"));
        registerQuitCleanup(other, () => order.push("other"));
    });
    assert.equal(app.listenerCount("will-quit"), 5);
    app.emit("will-quit", event);
    app.emit("will-quit", event);
    assert.deepEqual(order, ["first", "second", "veto", "third", "native", "fourth", "veto"]);
    assert.equal(app.listenerCount("will-quit"), 1);
    other.emit("will-quit");
    assert.equal(order.at(-1), "other");
    assert.equal(other.listenerCount("will-quit"), 0);
});

test("nested quits consume just the remaining cleanups and leave any new one for the next quit", () => {
    const app = new EventEmitter();
    const order = [];
    groupQuitCleanups(app, () => {
        registerQuitCleanup(app, () => {
            order.push("start");
            app.emit("will-quit");
            order.push("end");
        });
        registerQuitCleanup(app, () => {
            order.push("remaining");
            registerQuitCleanup(app, () => order.push("next"));
        });
    });
    assert.equal(app.listenerCount("will-quit"), 1);
    app.emit("will-quit");
    assert.deepEqual(order, ["start", "remaining", "end"]);
    app.emit("will-quit");
    assert.deepEqual(order, ["start", "remaining", "end", "next"]);
    assert.equal(app.listenerCount("will-quit"), 0);
});

test("a failed cleanup remains visible and leaves later listeners in order on the next quit", () => {
    const app = new EventEmitter();
    const order = [];
    const fault = Error("fixture");
    groupQuitCleanups(app, () => {
        registerQuitCleanup(app, () => {
            order.push("failed");
            throw fault;
        });
        registerQuitCleanup(app, () => order.push("remaining"));
        app.once("will-quit", () => order.push("native"));
    });
    assert.equal(app.listenerCount("will-quit"), 2);
    assert.throws(
        () => app.emit("will-quit"),
        (error) => error === fault
    );
    assert.deepEqual(order, ["failed"]);
    app.emit("will-quit");
    assert.deepEqual(order, ["failed", "remaining", "native"]);
    assert.equal(app.listenerCount("will-quit"), 0);
});

test("an earlier quit listener cannot add a cleanup to a group already waiting for this event", () => {
    for (const native of [true, false]) {
        const app = new EventEmitter();
        const order = [];
        const first = () => registerQuitCleanup(app, () => order.push("late"));
        groupQuitCleanups(app, () => {
            if (native) app.once("will-quit", first);
            else registerQuitCleanup(app, first);
            app.once("will-quit", () => order.push("between"));
            registerQuitCleanup(app, () => order.push("tail"));
            groupQuitCleanups(app, () => registerQuitCleanup(app, () => order.push("last")));
        });
        assert.equal(app.listenerCount("will-quit"), 3);
        app.emit("will-quit");
        assert.deepEqual(order, ["between", "tail", "last"]);
        app.emit("will-quit");
        assert.deepEqual(order, ["between", "tail", "last", "late"]);
        assert.equal(app.listenerCount("will-quit"), 0);
    }
});

test("failed installation closes the grouping window but retains cleanup of installed resources", () => {
    const app = new EventEmitter();
    const order = [];
    assert.throws(
        () =>
            groupQuitCleanups(app, () => {
                registerQuitCleanup(app, () => order.push("installed"));
                throw Error("setup aborted");
            }),
        /setup aborted/
    );
    registerQuitCleanup(app, () => order.push("later"));
    assert.equal(app.listenerCount("will-quit"), 2);
    app.emit("will-quit");
    assert.deepEqual(order, ["installed", "later"]);
});

test("host capabilities register once and keep each permission behind its required inputs", (t) => {
    for (const [api, files] of [
        [false, false],
        [true, false],
        [false, true],
        [true, true]
    ]) {
        const { requests, events, external, dashboard } = register(t, api, files);
        const full = api && files;
        assert.deepEqual(
            [...requests.keys()],
            [
                "app",
                "window",
                "webContent",
                "dialog",
                "globalShortcut",
                "nativeTheme",
                "powerSaveBlocker",
                "clipboard",
                "profiles-repository",
                "profile-directory",
                "cfw-repository",
                "profile-files",
                ...(files ? ["core-config"] : []),
                "network-info",
                ...(full
                    ? [
                          "external-navigation",
                          "application-folder",
                          "public-content",
                          "loopback-port",
                          "application-log-open",
                          "dhcp",
                          "clash-api",
                          "provider-file",
                          "clash-stream",
                          "user-processes-start",
                          "external-editor",
                          "profile-download",
                          "mixin-code-validate",
                          "user-script",
                          "core-lifecycle",
                          "core-log-open",
                          "core-log-read"
                      ]
                    : []),
                "native-admin"
            ]
        );
        assert.deepEqual(
            [...events],
            ["cleanup-done", ...(full ? ["application-log-write", "clash-api-cancel", "profile-download-cancel"] : [])]
        );
        assert.deepEqual(external, []);
        if (!full) continue;
        const open = requests.get("external-navigation");
        const sender = dashboard.webContents;
        const previous = { sender, senderFrame: sender.mainFrame };
        const safe = "https://example.invalid/";
        assert.throws(() => open({ sender: {}, senderFrame: sender.mainFrame }, safe), /Unauthorized/);
        assert.throws(() => open({ sender, senderFrame: {} }, safe), /Unauthorized/);
        assert.throws(() => open(previous, "file:///not-a-link"));
        sender.mainFrame = {};
        assert.throws(() => open(previous, safe), /Unauthorized/);
        assert.deepEqual(external, []);
        open({ sender, senderFrame: sender.mainFrame }, safe);
        assert.deepEqual(external, [safe]);
    }
});

test("each local core log starts with the controller information current at capture", async (t) => {
    let current, child, output;
    const { requests, dashboard, directory } = register(t, true, true, {
        getConnectionInfo: () => current,
        createWriteStream() {
            const log = new PassThrough();
            log.on("data", (chunk) => {
                output += chunk.toString();
            });
            return log;
        },
        spawn() {
            child = Object.assign(new EventEmitter(), {
                stdout: new PassThrough(),
                stderr: new PassThrough(),
                pid: 1,
                kill() {
                    this.emit("exit");
                    this.stdout.end();
                    this.stderr.end();
                    this.emit("close");
                    return true;
                }
            });
            queueMicrotask(() => child.emit("spawn"));
            return child;
        }
    });
    const clashPath = path.join(directory, ".config", "clash");
    fs.mkdirSync(path.join(clashPath, "logs"), { recursive: true });
    const sender = dashboard.webContents;
    const run = (...args) => requests.get("core-lifecycle")({ sender, senderFrame: sender.mainFrame }, ...args);
    for (const coreType of ["mihomo", "clash"]) {
        // Embedded NULs make this inert marker unusable as a header.
        const marker = "\0" + coreType + "\0";
        current = { secret: marker };
        output = "";
        await run("start", { clashPath, isLocalMode: true, logLevel: "info", coreType });
        child.stdout.write("ordinary-line\n" + marker.slice(0, 2));
        child.stdout.write(marker.slice(2) + "\n");
        child.stderr.write(marker + "\n");
        await run("stop");
        assert.equal(output.includes(marker), false);
        assert.equal(output.includes("ordinary-line"), true);
        assert.equal(output.split("<redacted>").length === 3, true);
    }
});
