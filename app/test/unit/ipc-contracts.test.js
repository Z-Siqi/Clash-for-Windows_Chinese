"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { IPC_CHANNELS: C, IPC_DEFINITIONS, assertIpcMessage } = require("../../main/src/shared/core/ipc/contracts");

test("tray selection accepts only the legacy signal or a complete group and node pair", () => {
    const channel = C.PERSIST_SELECTED_PROXY;
    assertIpcMessage(channel, "event", []);
    assertIpcMessage(channel, "event", ["group", "node"]);
    assertIpcMessage(channel, "event", ["group", null]);
    for (const args of [["group"], ["group", ""], ["", "node"], ["group", 1], ["group", "node", 1], [{}]])
        assert.throws(() => assertIpcMessage(channel, "event", args), { code: "CFW_INVALID_IPC_MESSAGE" });
    for (const method of ["send", "invoke"])
        assert.throws(() => assertIpcMessage(channel, method, ["group", "node"]), { code: "CFW_INVALID_IPC_MESSAGE" });
});
const { createAuthorizedIpcMain } = require("../../main/src/main/core/native/authorized-ipc");
const { createIpcTransport } = require("../../main/src/renderer/core/native/ipc-transport");
const { sendToRenderer } = require("../../main/src/main/core/native/ipc-sender");

test("provider source comparisons are valid only on writes with a well-formed digest", () => {
    const request = { home: "/temporary", kind: "rule", name: "cache", source: "text" };
    const check = (operation, expectedDigest) =>
        assertIpcMessage(C.PROVIDER_FILE, "invoke", [operation, { ...request, expectedDigest }]);
    const valid = "b".repeat(64);
    check("write", valid);
    for (const invalid of [null, true, "body", "a".repeat(63), "s".repeat(64)])
        assert.throws(() => check("write", invalid), { code: "CFW_INVALID_IPC_MESSAGE" });
    for (const other of ["read", "reveal", "open"])
        assert.throws(() => check(other, valid), { code: "CFW_INVALID_IPC_MESSAGE" });
});

test("provider reveal takes only an active provider identity", () => {
    const reveal = (request) => assertIpcMessage(C.PROVIDER_FILE, "invoke", ["reveal", request]);
    const request = { home: "/temporary", kind: "rule", name: "binary" };
    reveal(request);
    assert.throws(() => reveal({ home: request.home, kind: "rule", path: "unrelated" }), {
        code: "CFW_INVALID_IPC_MESSAGE"
    });
});

test("strict settings readback is optional and cannot be requested with arbitrary data", () => {
    const check = (request) => assertIpcMessage(C.CFW_REPOSITORY, "invoke", ["settings-load", request]);
    check({ home: "/temporary" });
    for (const requireReadable of [true, false]) check({ home: "/temporary", requireReadable });
    for (const requireReadable of [1, 0, null, {}, "true", []])
        assert.throws(() => check({ home: "/temporary", requireReadable }), { code: "CFW_INVALID_IPC_MESSAGE" });
});

test("settings creation may only narrow a save with a boolean condition", () => {
    const check = (request) => assertIpcMessage(C.CFW_REPOSITORY, "invoke", ["settings-save", request]);
    const save = { home: "/temporary", settings: {} };
    check(save);
    for (const createOnly of [true, false]) check({ ...save, createOnly });
    for (const createOnly of [1, 0, null, {}, "true", []])
        assert.throws(() => check({ ...save, createOnly }), { code: "CFW_INVALID_IPC_MESSAGE" });
});

test("a manual mixed-port comparison may name only a missing port, zero or a legal prior number", () => {
    const update = { home: "/temporary", key: "mixed-port", value: 24001 };
    const check = (request) => assertIpcMessage(C.CORE_CONFIG, "invoke", ["update-value", request]);
    check(update);
    for (const expectedMixedPort of [0, "missing", 1, 65535]) check({ ...update, expectedMixedPort });
    for (const expectedMixedPort of [-1, 0.5, 65536, "1", true, {}, [1], null])
        assert.throws(() => check({ ...update, expectedMixedPort }), { code: "CFW_INVALID_IPC_MESSAGE" });
});

test("a conditional profile review only narrows an existing read", () => {
    const request = { home: "/temporary", profilesPath: "/temporary/profiles", time: "one.yml" };
    const invoke = (operation, extra) =>
        assertIpcMessage(C.PROFILE_FILES, "invoke", [operation, { ...request, ...extra }]);
    const invalid = { code: "CFW_INVALID_IPC_MESSAGE" };
    invoke("read-profile", {});
    invoke("write-profile", { source: "{}", expectedDigest: "a".repeat(64) });
    for (const expectedDigest of [false, 42, null, "invalid", "a".repeat(63), "g".repeat(64)]) {
        assert.throws(() => invoke("write-profile", { source: "{}", expectedDigest }), invalid);
    }
    assert.throws(() => invoke("read-profile", { expectedDigest: "a".repeat(64) }), invalid);
    for (const review of [true, "a".repeat(64)]) {
        invoke("read-profile", { review });
        assert.throws(() => invoke("read-profile", { review, source: "{}" }), invalid);
        assert.throws(() => invoke("read-profile", { review, editId: 1 }), invalid);
        assert.throws(() => invoke("write-profile", { review, source: "{}" }), invalid);
        for (const name of ["delete-profile", "open-profile", "read-diff"])
            assert.throws(() => invoke(name, { review }), invalid);
    }
    for (const review of [false, null, 0, 1, {}, [], "true", "a".repeat(63), "A".repeat(64), "z".repeat(64)])
        assert.throws(() => invoke("read-profile", { review }), invalid);
});

test("graphical profile edit markers are optional bounded identifiers on the existing file channels", () => {
    const request = { home: "/temporary", profilesPath: "/temporary/profiles", time: "one.yml", source: "{}" };
    const check = (editId) => assertIpcMessage(C.PROFILE_FILES, "invoke", ["write-profile", { ...request, editId }]);
    assertIpcMessage(C.PROFILE_FILES, "invoke", ["write-profile", request]);
    assertIpcMessage(C.PROFILE_FILES_CHANGED, "event", ["one.yml"]);
    assertIpcMessage(C.PROFILE_FILES_CHANGED, "event", ["one.yml", "download"]);
    check(123);
    assertIpcMessage(C.PROFILE_FILES_CHANGED, "event", ["one.yml", 123]);
    for (const id of [1, 123, Number.MAX_SAFE_INTEGER])
        assertIpcMessage(C.PROFILE_FILES_CHANGED, "event", ["one.yml", "replaced-edit", id]);
    for (const invalid of [0, -1, 0.5, Number.MAX_SAFE_INTEGER + 1, "123", false, {}]) {
        assert.throws(() => check(invalid), { code: "CFW_INVALID_IPC_MESSAGE" });
        assert.throws(() => assertIpcMessage(C.PROFILE_FILES_CHANGED, "event", ["one.yml", invalid]), {
            code: "CFW_INVALID_IPC_MESSAGE"
        });
        assert.throws(() => assertIpcMessage(C.PROFILE_FILES_CHANGED, "event", ["one.yml", "replaced-edit", invalid]), {
            code: "CFW_INVALID_IPC_MESSAGE"
        });
    }
    for (const suffix of [
        ["replaced-edit"],
        ["replaced-edit", undefined],
        ["replaced-edit", 1, "extra"],
        ["download", 1],
        [1, 1],
        ["other", 1],
        [{ replaced: 1 }]
    ]) {
        assert.throws(() => assertIpcMessage(C.PROFILE_FILES_CHANGED, "event", ["one.yml", ...suffix]), {
            code: "CFW_INVALID_IPC_MESSAGE"
        });
    }
    for (const direction of ["invoke", "send"]) {
        assert.throws(() => assertIpcMessage(C.PROFILE_FILES_CHANGED, direction, ["one.yml", "replaced-edit", 1]), {
            code: "CFW_INVALID_IPC_MESSAGE"
        });
    }
    assert.throws(() => assertIpcMessage(C.PROFILE_FILES_CHANGED, "send", ["one.yml", 123]), {
        code: "CFW_INVALID_IPC_MESSAGE"
    });
});

test("checked profile saves validate their optional previous record and file comparison before dispatch", () => {
    const save = (previous) =>
        assertIpcMessage(C.PROFILES_REPOSITORY, "invoke", [
            "save",
            {
                home: "/temporary",
                profilesPath: "/temporary/profiles",
                profiles: { index: -1, files: [{ time: "one.yml" }] },
                previous
            }
        ]);
    const previous = { index: -1, downloadTime: "one.yml", entry: { time: "one.yml" }, sourceDigest: "1".repeat(64) };
    save(undefined);
    save({ index: 0 });
    save(previous);
    for (const wrong of [{ index: 1.25 }, { downloadTime: 3 }, { sourceDigest: "X".repeat(64) }, { entry: "one.yml" }])
        assert.throws(() => save({ ...previous, ...wrong }), { code: "CFW_INVALID_IPC_MESSAGE" });
});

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
