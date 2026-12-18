"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter, once } = require("node:events");
const { registerApplicationIpc } = require("../../main/src/main/features/application/register-application-ipc");
const { registerCoreLifecycleIpc } = require("../../main/src/main/features/clash-core/register-core-lifecycle-ipc");
const { registerCoreShutdown } = require("../../main/src/main/features/clash-core/register-core-shutdown");
const { createCoreLifecycleClient } = require("../../main/src/renderer/core/native/core-lifecycle-client");

function harness() {
    const notifications = [];
    const mainFrame = {};
    const webContents = { mainFrame, isDestroyed: () => false, send: (...args) => notifications.push(args) };
    const event = { sender: webContents, senderFrame: mainFrame };
    return { notifications, event, webContents, getMainWindow: () => ({ webContents, isMaximized: () => false }) };
}

test("core IPC authorizes the dashboard frame and suppresses events after navigation or delivery failure", () => {
    const { event, webContents, getMainWindow, notifications } = harness();
    let handle;
    let report;
    registerCoreLifecycleIpc({
        ipcMain: {
            handle(channel, callback) {
                assert.equal(channel, "core-lifecycle");
                handle = callback;
            }
        },
        getMainWindow,
        lifecycle: {
            start(_request, publish) {
                report = publish;
            },
            stop() {},
            getStatus() {
                return { connected: false };
            }
        }
    });
    assert.throws(() => handle({ ...event, sender: {} }, "start"), /main frame/);
    assert.throws(() => handle({ ...event, senderFrame: {} }, "start"), /main frame/);
    assert.throws(() => handle(event, "exec"), /Unsupported/);
    assert.throws(() => handle(event, "start", []), /Invalid/);
    assert.throws(() => handle(event, "start", { requestId: "1" }), /identity/);
    assert.deepEqual(handle(event, "status"), { connected: false });

    handle(event, "start", { requestId: 17 });
    report("ready");
    assert.deepEqual(notifications, [["core-lifecycle-event", { requestId: 17, type: "ready", value: undefined }]]);
    webContents.send = () => {
        throw new Error("the frame closed during send");
    };
    assert.doesNotThrow(() => report("ready"));
    webContents.send = (...args) => notifications.push(args);
    webContents.mainFrame = {};
    report("ready");
    assert.equal(notifications.length, 1, "a replacement frame cannot receive events from the previous frame");
});

test("core client accepts events and service fallback only for its current start request", async () => {
    const invocations = [];
    const replies = [];
    let listener;
    const client = createCoreLifecycleClient({
        ipcRenderer: {
            on(channel, callback) {
                assert.equal(channel, "core-lifecycle-event");
                listener = callback;
            },
            invoke(...args) {
                invocations.push(args);
                if (args[1] === "stop") return Promise.resolve(null);
                return new Promise((resolve) => replies.push(resolve));
            }
        }
    });
    const events = [];
    const request = {
        clashPath: "home",
        coreType: "clash",
        logLevel: "info",
        isLocalMode: true,
        lightweightMode: false,
        binaryPath: "untrusted.exe",
        onCoreReady: () => events.push("ready"),
        onLogFile: (value) => events.push(value),
        onServiceFallback: () => events.push("current fallback")
    };
    const old = client.start({
        ...request,
        onServiceFallback: () => assert.fail("stale fallback cannot start another core")
    });
    const current = client.start(request);
    assert.equal(Object.hasOwn(invocations[0][2], "binaryPath"), false);
    const [previousId, currentId] = invocations.map(([_channel, _operation, options]) => options.requestId);
    assert.notEqual(previousId, currentId);
    listener({}, { type: "ready", requestId: previousId });
    listener({}, { type: "log", requestId: currentId, value: "core.log" });
    listener({}, { type: "ready", requestId: currentId });
    replies[0]({ fallback: true });
    replies[1]({ fallback: true });
    await Promise.all([old, current]);
    await client.stop({ lightweightMode: false, processHandle: { pid: 999 } });
    listener({}, { type: "ready", requestId: currentId });
    assert.deepEqual(events, ["core.log", "ready", "current fallback"]);
    assert.deepEqual(invocations.at(-1), ["core-lifecycle", "stop", { lightweightMode: false }]);
});

for (const mode of [undefined, "lightweight"]) {
    test(`authorized ${mode || "normal"} close waits for core cleanup before Electron quits`, async () => {
        const { event, getMainWindow } = harness();
        const app = new EventEmitter();
        const calls = [];
        app.quit = () => {
            let prevented = false;
            app.emit("before-quit", {
                preventDefault: () => {
                    prevented = true;
                }
            });
            if (!prevented) app.emit("will-quit");
        };
        let release;
        const lifecycle = {
            shutdown: (options) => {
                calls.push(options);
                return new Promise((resolve) => {
                    release = resolve;
                });
            }
        };
        const { stopCore, preserveServiceOnQuit } = registerCoreShutdown({ app, lifecycle, logger: console });
        const ipcListeners = {};
        registerApplicationIpc({
            app,
            ipcMain: {
                on(channel, listener) {
                    ipcListeners[channel] = listener;
                },
                handle() {}
            },
            getMainWindow,
            stopCore,
            preserveServiceOnQuit
        });
        app.emit("before-quit", { preventDefault: () => assert.fail("close-to-tray must not start core disposal") });
        assert.deepEqual(calls, []);

        let exited = false;
        app.once("will-quit", () => {
            exited = true;
        });
        const done = once(app, "will-quit");
        ipcListeners["cleanup-done"](event, mode);
        assert.equal(exited, false);
        app.quit();
        assert.equal(exited, false);
        assert.deepEqual(calls, [{ preserveService: mode === "lightweight" }]);
        release();
        await done;
        assert.equal(exited, true);
    });
}

test("a renderer-requested exit waits for core cleanup and preserves the requested exit code", async () => {
    const { event, getMainWindow } = harness();
    const app = new EventEmitter();
    const calls = [];
    let release;
    let handle;
    app.exit = (code) => calls.push(code);
    const lifecycle = {
        shutdown: () =>
            new Promise((resolve) => {
                release = resolve;
            })
    };
    const { stopCore, preserveServiceOnQuit } = registerCoreShutdown({ app, lifecycle, logger: console });
    registerApplicationIpc({
        app,
        ipcMain: {
            on() {},
            handle(_channel, callback) {
                handle = callback;
            }
        },
        getMainWindow,
        stopCore,
        preserveServiceOnQuit
    });
    const exit = handle(event, "exit", 7);
    assert.deepEqual(calls, []);
    release();
    await exit;
    assert.deepEqual(calls, [7]);
});

test("an explicit exit receives core cleanup failure and never requests native process exit", async () => {
    const { event, getMainWindow } = harness(),
        app = new EventEmitter(),
        calls = [];
    const failure = Error("fixture core cleanup failed");
    let handle;
    app.exit = (code) => calls.push(code);
    const shutdown = registerCoreShutdown({
        app,
        lifecycle: {
            async shutdown() {
                throw failure;
            }
        },
        logger: { error() {} }
    });
    registerApplicationIpc({
        app,
        ipcMain: {
            on() {},
            handle(_channel, callback) {
                handle = callback;
            }
        },
        getMainWindow,
        stopCore: shutdown.stopCore,
        preserveServiceOnQuit: shutdown.preserveServiceOnQuit
    });
    await assert.rejects(handle(event, "exit", 7), (error) => error === failure);
    assert.deepEqual(calls, []);
});

test("native quit joins an already pending explicit cleanup and resumes only once", async () => {
    const app = new EventEmitter(),
        calls = [];
    let release,
        quits = 0;
    app.isQuiting = true;
    app.quit = () => {
        quits++;
        let prevented = false;
        app.emit("before-quit", {
            preventDefault() {
                prevented = true;
            }
        });
        if (!prevented) app.emit("will-quit");
    };
    const owner = registerCoreShutdown({
        app,
        lifecycle: {
            shutdown(options) {
                calls.push(options);
                return new Promise((resolve) => {
                    release = resolve;
                });
            }
        },
        logger: console
    });
    const stopping = owner.stopCore(),
        done = once(app, "will-quit");
    app.quit();
    app.emit("before-quit", { preventDefault() {} });
    release();
    await stopping;
    await done;
    assert.equal(quits, 2);
    assert.deepEqual(calls, [{ preserveService: false }]);
});
