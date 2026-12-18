"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { IPC_CHANNELS: C, IPC_DEFINITIONS, assertIpcMessage } = require("../../main/src/shared/core/ipc/contracts");
const { createAuthorizedIpcMain } = require("../../main/src/main/core/native/authorized-ipc");
const { createIpcTransport } = require("../../main/src/renderer/core/native/ipc-transport");
const { sendToRenderer } = require("../../main/src/main/core/native/ipc-sender");

test("the named IPC catalog covers request direction, method and operation arguments", () => {
    assert.deepEqual(Object.values(C).sort(), Object.keys(IPC_DEFINITIONS).sort());
    assertIpcMessage(C.WINDOW, "invoke", ["setAlwaysOnTop", true]);
    assertIpcMessage(C.CORE_LIFECYCLE, "invoke", ["start", { clashPath: "/temporary", coreType: "mihomo" }]);
    assertIpcMessage(C.PROFILES_REPOSITORY, "invoke", [
        "save",
        { home: "/temporary", profilesPath: "/temporary/profiles", profiles: { files: [], index: -1 } }
    ]);
    assertIpcMessage(C.PROFILES_REPOSITORY, "invoke", [
        "remove",
        { home: "/temporary", profilesPath: "/temporary/profiles", time: "1.yml" }
    ]);
    assertIpcMessage(C.NATIVE_ADMIN, "invoke", [
        "tun",
        "cancel",
        { clashPath: "/temporary", filesPath: "/packaged", requestId: "123-4" }
    ]);
    assertIpcMessage(C.MODE_CHANGED, "send", ["rule"]);
    assertIpcMessage(C.CFW_REPOSITORY, "invoke", ["settings-save", { home: "/temporary", settings: {} }]);
    assert.throws(
        () => assertIpcMessage(C.CFW_REPOSITORY, "sync", ["settings-save", { home: "/temporary", settings: {} }]),
        /Invalid/
    );
    // The real copy/local-profile command reads its selected source natively.
    assertIpcMessage(C.PROFILE_FILES, "invoke", [
        "create-local",
        { home: "/temporary", profilesPath: "/temporary/profiles", sourceTime: "1.yml" }
    ]);
    assertIpcMessage(C.PROFILE_FILES, "invoke", [
        "create-local",
        { home: "/temporary", profilesPath: "/temporary/profiles" }
    ]);
    assertIpcMessage(C.CLASH_API, "invoke", [
        "getConfig",
        { id: 1, args: [], options: { timeout: undefined, params: undefined, acceptAllStatus: false } }
    ]);
    assertIpcMessage(C.CLASH_API, "invoke", [
        "putConfig",
        { id: 2, args: [{ payload: "mode: rule\nrules: []\n" }], options: { timeout: 300000, acceptAllStatus: true } }
    ]);
    assertIpcMessage(C.MODE_CHANGED, "event", ["rule", 1]);
    assertIpcMessage(C.APPLICATION_READY, "send", []);
    assertIpcMessage(C.WLAN_STATUS_CHANGED, "event", [{ type: "network", code: "network_interfaces_changed" }]);
    assertIpcMessage(C.WLAN_STATUS_LISTEN_ERROR, "event", ["Network monitoring failed"]);
    for (const [channel, method, args] of [
        [C.WINDOW, "send", ["close"]],
        [C.APPLICATION_READY, "send", [true]],
        [C.APPLICATION_READY, "event", []],
        [C.WLAN_STATUS_CHANGED, "event", [{ ssid: "unrelated legacy test shape" }]],
        [C.WLAN_STATUS_CHANGED, "event", [{ type: "network", code: 1 }]],
        [C.CFW_REPOSITORY, "invoke", ["profiles-load", { home: "/temporary", profilesPath: "/temporary/profiles" }]],
        [C.APP_EXIT, "invoke", []],
        [C.WINDOW, "invoke", ["setAlwaysOnTop", "true"]],
        [C.APP, "invoke", ["getPath", "arbitrary"]],
        [C.CORE_LIFECYCLE, "invoke", ["start", { coreType: "mihomo" }]],
        [C.NATIVE_ADMIN, "invoke", ["service", "execute", { clashPath: "/temporary", filesPath: "/packaged" }]],
        [C.LOOPBACK_PORT, "invoke", ["available", "7890"]],
        [C.CLASH_API, "invoke", ["arbitrary", { id: 1, args: [] }]],
        [C.CLASH_API, "invoke", ["getConfig", { id: 1, args: ["unexpected"] }]],
        [C.MODE_CHANGED, "send", ["rule", 1]],
        [C.MODE_CHANGED, "event", ["arbitrary"]]
    ])
        assert.throws(() => assertIpcMessage(channel, method, args), { code: "CFW_INVALID_IPC_MESSAGE" });
    for (const port of [0, -1, 65536, 1.5, NaN, Infinity])
        assert.throws(() => assertIpcMessage(C.LOOPBACK_PORT, "invoke", ["available", port]));
    const invalid = "fixture-value-that-must-not-enter-errors";
    assert.throws(
        () => assertIpcMessage(C.APP, "invoke", [invalid]),
        (error) => !error.message.includes(invalid)
    );
    assert.throws(
        () => assertIpcMessage(invalid, "send", []),
        (error) => !error.message.includes(invalid)
    );
});

test("fresh-profile TAP requests preserve absent preferences as null", () => {
    const home = { clashPath: "/temporary", filesPath: "/packaged" };
    // localStorage returns null until the user saves TAP address preferences.
    const start = { ...home, mixedPort: 7890, requestId: "1700000000000-1", tapInfo: null, allowMulticast: false };
    assertIpcMessage(C.NATIVE_ADMIN, "invoke", ["tun", "start", start]);
    assertIpcMessage(C.NATIVE_ADMIN, "invoke", ["tun", "setup", { ...home, install: true, tapInfo: null }]);
    assert.throws(
        () => assertIpcMessage(C.NATIVE_ADMIN, "invoke", ["tun", "start", { ...start, tapInfo: "invalid" }]),
        { code: "CFW_INVALID_IPC_MESSAGE" }
    );
});

test("main authorization precedes payload validation and removed synchronous routes reject registration", () => {
    const handlers = new Map(),
        listeners = new Map();
    const owner = { mainFrame: {} },
        indicator = { mainFrame: {} };
    const calls = [];
    const ipc = createAuthorizedIpcMain({
        ipcMain: {
            handle: (name, callback) => handlers.set(name, callback),
            on: (name, callback) => listeners.set(name, callback)
        },
        getMainWindow: () => ({ webContents: owner }),
        getIndicatorWindow: () => ({ webContents: indicator })
    });
    ipc.handle(C.WINDOW_CONTROL, (_event, operation) => calls.push(operation));
    ipc.handle(C.CFW_REPOSITORY, () => calls.push("repository"));
    assert.throws(() => ipc.on(C.CFW_REPOSITORY, () => {}), /not a send/);
    const event = { sender: owner, senderFrame: owner.mainFrame };
    assert.throws(() => handlers.get(C.WINDOW_CONTROL)({ sender: owner, senderFrame: {} }, "invalid"), /Unauthorized/);
    assert.throws(() => handlers.get(C.WINDOW_CONTROL)(event, "invalid"), /Invalid application IPC message/);
    handlers.get(C.WINDOW_CONTROL)({ sender: indicator, senderFrame: indicator.mainFrame }, "show");
    assert.throws(
        () => handlers.get(C.WINDOW_CONTROL)({ sender: indicator, senderFrame: indicator.mainFrame }, "hide"),
        /Unauthorized/
    );
    assert.throws(
        () => handlers.get(C.CFW_REPOSITORY)(event, "settings-save", { home: "/temporary", settings: null }),
        /Invalid application IPC message/
    );
    assert.deepEqual(calls, ["show"]);
});

test("application readiness accepts only an empty dashboard main-frame send", () => {
    let receive;
    let ready = 0;
    const owner = { mainFrame: {} };
    const indicator = { mainFrame: {} };
    const ipc = createAuthorizedIpcMain({
        ipcMain: {
            on(_channel, listener) {
                receive = listener;
            }
        },
        getMainWindow: () => ({ webContents: owner }),
        getIndicatorWindow: () => ({ webContents: indicator })
    });
    ipc.on(C.APPLICATION_READY, () => ready++);
    receive({ sender: owner, senderFrame: owner.mainFrame });
    receive({ sender: owner, senderFrame: {} });
    receive({ sender: indicator, senderFrame: indicator.mainFrame });
    receive({ sender: owner, senderFrame: owner.mainFrame }, true);
    assert.equal(ready, 1);
});

test("renderer transport validates outgoing requests, rejects malformed host events and retires listeners", async () => {
    const raw = new EventEmitter();
    const calls = [];
    raw.invoke = async (...args) => {
        calls.push(args);
        return true;
    };
    raw.send = (...args) => calls.push(args);
    const ipc = createIpcTransport(raw);
    await ipc.invoke(C.WINDOW, "setAlwaysOnTop", true);
    await assert.rejects(ipc.invoke(C.WINDOW, "setAlwaysOnTop", "true"), { code: "CFW_INVALID_IPC_MESSAGE" });
    assert.equal(calls.length, 1);
    const received = [];
    const listener = (_event, value) => received.push(value);
    ipc.on(C.NATIVE_THEME_UPDATED, listener);
    raw.emit(C.NATIVE_THEME_UPDATED, {}, "true");
    raw.emit(C.NATIVE_THEME_UPDATED, {}, true);
    assert.deepEqual(received, [true]);
    ipc.removeListener(C.NATIVE_THEME_UPDATED, listener);
    assert.equal(raw.listenerCount(C.NATIVE_THEME_UPDATED), 0);
    ipc.on(C.NATIVE_THEME_UPDATED, listener);
    ipc.dispose();
    assert.equal(raw.listenerCount(C.NATIVE_THEME_UPDATED), 0);
    await assert.rejects(ipc.invoke(C.WINDOW, "close"), /unmounted/);
});

test("native event sends validate the renderer direction and tolerate an absent optional window", () => {
    const sent = [];
    const target = { send: (...args) => sent.push(args) };
    sendToRenderer(target, C.NATIVE_THEME_UPDATED, true);
    assert.deepEqual(sent, [[C.NATIVE_THEME_UPDATED, true]]);
    assert.throws(() => sendToRenderer(target, C.NATIVE_THEME_UPDATED, "true"), { code: "CFW_INVALID_IPC_MESSAGE" });
    assert.throws(() => sendToRenderer(target, C.NATIVE_ADMIN, "service", "status", {}), {
        code: "CFW_INVALID_IPC_MESSAGE"
    });
    sendToRenderer(undefined, C.APP_EXIT);
    assert.equal(sent.length, 1);
});
