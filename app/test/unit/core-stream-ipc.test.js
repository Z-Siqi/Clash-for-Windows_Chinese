"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { registerCoreStreamIpc } = require("../../main/src/main/features/clash-core/register-core-stream-ipc");
const { createCoreStreamClient } = require("../../main/src/renderer/core/native/core-stream-client");

test("stream subscriptions survive controller startup and reconnect without route changes", async () => {
    let ready = false;
    let listener;
    let failStart = true;
    const timers = new Map();
    const calls = [];
    const open = createCoreStreamClient({
        isReady: () => ready,
        schedule(callback) {
            const handle = {};
            timers.set(handle, callback);
            return handle;
        },
        cancel(handle) {
            timers.delete(handle);
        },
        ipcRenderer: {
            on(_channel, callback) {
                listener = callback;
            },
            async invoke(...args) {
                calls.push(args);
                if (args[1] === "start" && failStart) {
                    failStart = false;
                    throw Error("not ready");
                }
            }
        }
    });
    const tick = async () => {
        const [handle, callback] = timers.entries().next().value;
        timers.delete(handle);
        callback();
        await Promise.resolve();
    };
    let payload;
    const stream = open("connections").on("message", (value) => {
        payload = value;
    });
    assert.equal(calls.length, 0);
    ready = true;
    await tick();
    await tick();
    const id = calls.at(-1)[2].id;
    listener({}, { id, type: "open" });
    listener({}, { id, type: "message", value: "first snapshot" });
    assert.equal(payload, "first snapshot");
    assert.equal(stream.readyState, 1);
    listener({}, { id, type: "close" });
    assert.equal(timers.size, 1);
    await tick();
    const replacementId = calls.at(-1)[2].id;
    assert.notEqual(replacementId, id);
    listener({}, { id, type: "message", value: "stale snapshot" });
    assert.equal(payload, "first snapshot");
    listener({}, { id: replacementId, type: "close" });
    stream.terminate();
    assert.equal(timers.size, 0);
    assert.equal(stream.readyState, 3);
});

function harness() {
    let handler;
    const sockets = [];
    const messages = [];
    class FakeSocket extends EventEmitter {
        constructor(url) {
            super();
            this.url = url;
            sockets.push(this);
        }
        terminate() {
            this.terminated = true;
            this.emit("close");
        }
    }
    const createContents = () =>
        Object.assign(new EventEmitter(), {
            mainFrame: {},
            isDestroyed: () => false,
            send: (...args) => messages.push(args)
        });
    const webContents = createContents(),
        app = new EventEmitter();
    let currentContents = webContents;
    const event = { sender: webContents, senderFrame: webContents.mainFrame };
    registerCoreStreamIpc({
        app,
        ipcMain: {
            handle(channel, callback) {
                assert.equal(channel, "clash-stream");
                handler = callback;
            }
        },
        getMainWindow: () => ({ webContents: currentContents }),
        WebSocket: FakeSocket,
        getConnectionInfo: () => ({ controllerPort: 9090, secret: "" })
    });
    return {
        handler,
        event,
        sockets,
        messages,
        webContents,
        app,
        replaceWindow() {
            currentContents = createContents();
            return { sender: currentContents, senderFrame: currentContents.mainFrame };
        }
    };
}

test("controller streams accept only named loopback subscriptions and dashboard main-frame callers", () => {
    const { handler, event, sockets } = harness();
    assert.throws(() => handler({ ...event, senderFrame: {} }, "start", { id: 1, endpoint: "traffic" }), /main frame/);
    assert.throws(() => handler(event, "start", { id: 1, endpoint: "https://remote.test" }), /Unsupported/);
    assert.throws(() => handler(event, "start", { id: 1, endpoint: "logs", query: ["token=override"] }), /options/);
    assert.throws(() => handler(event, "start", { id: 1, endpoint: "memory", query: ["level=info"] }), /options/);
    assert.equal(sockets.length, 0);
    handler(event, "start", { id: 1, endpoint: "logs", query: ["level=info", "format=structured"] });
    assert.equal(sockets[0].url, "ws://127.0.0.1:9090/logs?token=&level=info&format=structured");
    handler(event, "start", { id: 2, endpoint: "memory" });
    assert.equal(new URL(sockets[1].url).pathname, "/memory");
});

test("controller streams relay plain data, sanitize errors and close when the renderer goes away", () => {
    const { handler, event, sockets, messages, webContents } = harness();
    handler(event, "start", { id: 1, endpoint: "traffic" });
    sockets[0].emit("message", Buffer.from('{"up":1,"down":2}'));
    assert.deepEqual(messages.at(-1), ["clash-stream-event", { id: 1, type: "message", value: '{"up":1,"down":2}' }]);
    sockets[0].emit("error", new Error("sensitive transport diagnostic"));
    assert.equal(messages.at(-1)[1].value, "Controller stream unavailable");
    webContents.emit("render-process-gone");
    assert.equal(sockets[0].terminated, true);
});

test("stream client preserves message/terminate behavior without exposing a native socket", async () => {
    let listener;
    const calls = [];
    const open = createCoreStreamClient({
        isReady: () => true,
        ipcRenderer: {
            on(channel, callback) {
                assert.equal(channel, "clash-stream-event");
                listener = callback;
            },
            async invoke(...args) {
                calls.push(args);
            }
        }
    });
    let payload;
    const stream = open("connections").on("message", (value) => {
        payload = value;
    });
    const id = calls[0][2].id;
    listener({}, { id, type: "message", value: "{}" });
    assert.equal(payload, "{}");
    stream.terminate();
    assert.equal(calls[1][1], "stop");
    listener({}, { id, type: "message", value: "ignored" });
    assert.equal(payload, "{}");
});

test("retired sockets cannot publish into a reused subscription identity", () => {
    const f = harness();
    f.handler(f.event, "start", { id: 1, endpoint: "traffic" });
    f.handler(f.event, "stop", { id: 1 });
    f.handler(f.event, "start", { id: 1, endpoint: "traffic" });
    for (const [name, value] of [["open"], ["message", Buffer.from("stale")], ["error", Error("retired")], ["close"]])
        f.sockets[0].emit(name, value);
    assert.deepEqual(f.messages, []);
    f.sockets[1].emit("message", Buffer.from("current"));
    assert.deepEqual(f.messages, [["clash-stream-event", { id: 1, type: "message", value: "current" }]]);
    f.app.emit("will-quit");
    assert.equal(f.sockets[1].terminated, true);
});

test("old dashboard events cannot retire streams belonging to a replacement dashboard", () => {
    const f = harness();
    f.handler(f.event, "start", { id: 1, endpoint: "traffic" });
    const next = f.replaceWindow();
    f.sockets[0].emit("message", Buffer.from("revoked"));
    assert.deepEqual(f.messages, []);
    assert.equal(f.sockets[0].terminated, true);
    f.handler(next, "start", { id: 2, endpoint: "traffic" });
    assert.equal(f.sockets[0].terminated, true);
    for (const name of ["destroyed", "render-process-gone"]) f.webContents.emit(name);
    f.webContents.emit("did-start-navigation", {}, "file:///fixture", false, true);
    assert.notEqual(f.sockets[1].terminated, true);
    f.sockets[1].emit("open");
    assert.deepEqual(f.messages.at(-1), ["clash-stream-event", { id: 2, type: "open", value: undefined }]);
    f.app.emit("will-quit");
    assert.equal(f.sockets[1].terminated, true);
});

test("failed IPC delivery retires only owned controller sockets without escaping the native callback", () => {
    const f = harness();
    f.handler(f.event, "start", { id: 1, endpoint: "traffic" });
    f.webContents.send = () => {
        throw Error("fixture dashboard retired");
    };
    assert.doesNotThrow(() => f.sockets[0].emit("message", Buffer.from("current")));
    assert.equal(f.sockets[0].terminated, true);
    f.app.emit("will-quit");
    assert.throws(() => f.handler(f.event, "start", { id: 2, endpoint: "traffic" }), /closed/);
});

test("traffic continues through SPA navigation and subframes but a replacement document revokes it", () => {
    const f = harness();
    f.handler(f.event, "start", { id: 1, endpoint: "traffic" });
    f.sockets[0].emit("message", Buffer.from("before route"));
    f.webContents.emit("did-start-loading");
    f.webContents.emit("did-start-navigation", {}, "file:///fixture#/connections", true, true);
    f.webContents.emit("did-start-navigation", {}, "https://fixture.invalid/", false, false);
    f.sockets[0].emit("message", Buffer.from("after route"));
    assert.notEqual(f.sockets[0].terminated, true);
    assert.equal(f.messages.at(-1)[1].value, "after route");
    f.webContents.emit("did-start-navigation", {}, "file:///fixture", false, true);
    assert.equal(f.sockets[0].terminated, true);
    const count = f.messages.length;
    f.sockets[0].emit("message", Buffer.from("obsolete"));
    assert.equal(f.messages.length, count);
});

test("stream clients remove only their own listener across repeated lifetimes", async () => {
    const ipc = new EventEmitter();
    const starts = [];
    ipc.invoke = async (_channel, operation, request) => {
        if (operation === "start") starts.push(request.id);
    };
    const channel = "clash-stream-event";
    const open = () => createCoreStreamClient({ ipcRenderer: ipc, isReady: () => true });
    const first = open();
    const firstStream = first("traffic");
    const second = open();
    const received = [];
    second("traffic").on("message", (value) => received.push(value));
    assert.equal(ipc.listenerCount(channel), 2);
    first.dispose();
    first.dispose();
    assert.equal(ipc.listenerCount(channel), 1);
    ipc.emit(channel, {}, { id: starts[0], type: "message", value: "retired" });
    ipc.emit(channel, {}, { id: starts[1], type: "message", value: "current" });
    assert.deepEqual(received, ["current"]);
    assert.equal(firstStream.readyState, 3);
    second.dispose();
    const third = open();
    assert.equal(ipc.listenerCount(channel), 1);
    third.dispose();
    assert.equal(ipc.listenerCount(channel), 0);
});
