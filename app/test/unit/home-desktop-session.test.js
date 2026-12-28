"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { HomeDesktopSession } = require("../../main/src/renderer/features/home/desktop-session");
const { createHomeDesktopSession } = require("../../main/src/renderer/features/home/desktop-session-adapter");
const { HomeEventSubscriptions } = require("../../main/src/renderer/features/home/event-subscriptions");
const { IPC_CHANNELS } = require("../../main/src/shared/core/ipc/contracts");

function fixture() {
    const ipc = new EventEmitter(),
        records = [],
        keys = new Map();
    ipc.send = () => {};
    ipc.invoke = async () => {};
    const events = new HomeEventSubscriptions({
        ipcRenderer: ipc,
        mousetrap: {
            bind: (key, handler) => keys.set(String(key), handler),
            unbind: (key) => keys.delete(String(key))
        },
        window: { addEventListener() {}, removeEventListener() {} }
    });
    const state = {
        stopping: false,
        serviceBusy: false,
        mixin: true,
        tun: false,
        lightweight: false,
        local: true,
        folder: "profiles",
        coreRevision: 2,
        applyRevision: 3,
        files: [{ time: "a.yaml", url: "https://fixture.test/a" }],
        menuItems: []
    };
    const dependencies = {
        events,
        ipc,
        state: { read: () => state, theme() {}, visible() {}, suspended() {}, lightweightClosed() {}, navigated() {} },
        actions: {
            shortcut: async () => {},
            breakConnections: async () => {},
            persistProxy: async () => {},
            quit: async () => {},
            proxy: async (...args) => records.push(["proxy", ...args]),
            toggle: async (...args) => records.push(["toggle", ...args]),
            script() {},
            mode: async (...args) => records.push(["mode", ...args]),
            refresh: async (candidate) => {
                records.push(["refresh", candidate]);
                return { success: true };
            },
            detectInterface: async () => {},
            ssid: async () => {}
        },
        view: {
            navigate: async (path) => records.push(["navigate", path]),
            downloaded: (_result, status) => records.push(["downloaded", status])
        },
        download: async () => ({ success: true, targetIndex: 9, targetTime: "a.yaml" }),
        debounce: (handler) => handler,
        report() {}
    };
    return { owner: new HomeDesktopSession(dependencies), dependencies, ipc, events, records, state, keys };
}

test("lightweight close keeps the desktop while it supplies a network resource or is changing one", () => {
    const { events, ipc } = fixture();
    const actions = [];
    const home = {
        settings: { lightweightMode: true, systemProxyTypeIndex: 1 },
        isLocalMode: false,
        isSystemProxyOn: true,
        isTunEnable: true,
        setIsWindowShow: ({ isShow }) => actions.push(isShow)
    };
    let dns = false;
    ipc.send = (channel, mode) => {
        if (channel === IPC_CHANNELS.CLEANUP_DONE) actions.push(mode);
    };
    const session = createHomeDesktopSession(home, {
        events,
        electron: { ipcRenderer: ipc },
        cache: { put: (key, value) => actions.push([key, value]) },
        keys: { IS_LIGHTWEIGHT_MODE_CLOSE: "light" },
        isWindows: () => true,
        hasDnsChange: () => dns
    });
    session.bind();
    const close = () => ipc.emit(IPC_CHANNELS.WINDOW_EVENT, {}, "close");
    close();
    ipc.emit(IPC_CHANNELS.WINDOW_EVENT, {}, "hide");
    assert.deepEqual(actions, [false], "active PAC must still receive hide without exiting");
    home.isSystemProxyOn = false;
    home.proxyBusy = true;
    close();
    home.proxyBusy = false;
    home.tun2socks = { pid: 4 };
    close();
    home.tun2socks = null;
    dns = true;
    close();
    dns = false;
    home.isLocalMode = true;
    close();
    assert.deepEqual(actions, [false]);
    home.isLocalMode = false;
    close();
    home.isSystemProxyOn = true;
    home.settings.systemProxyTypeIndex = 0;
    close();
    assert.deepEqual(actions, [false, ["light", true], "lightweight", ["light", true], "lightweight"]);
    assert.equal(home.settings.lightweightMode, true);
    session.dispose();
});

test("desktop subscriptions preserve numeric tray operation identities and bind only once", async () => {
    const item = fixture();
    item.owner.bind();
    item.owner.bind();
    const event = { sender: "fixture" };
    item.ipc.emit(IPC_CHANNELS.SYSTEM_PROXY_CHANGED, event, true, 11);
    item.ipc.emit(IPC_CHANNELS.TUN_CHANGED, event, false, 12);
    item.ipc.emit(IPC_CHANNELS.MODE_CHANGED, event, "rule", 13);
    assert.deepEqual(item.records, [
        ["proxy", true, 11],
        ["toggle", "tun", false, 12],
        ["mode", "rule", 13]
    ]);
    item.state.serviceBusy = true;
    item.ipc.emit(IPC_CHANNELS.MENU_ITEM_CHANGE, event, "server");
    assert.equal(item.records.length, 3);
    item.owner.dispose();
    assert.equal(item.ipc.eventNames().length, 0);
});

test("late deep-link downloads cannot notify, select, refresh or quit a disposed dashboard", async () => {
    const item = fixture();
    let finish;
    item.dependencies.download = () =>
        new Promise((resolve) => {
            finish = resolve;
        });
    const operation = item.owner.open(["clash://install-config?url=https%3A%2F%2Ffixture.test%2Fa", "clash://quit"]);
    item.owner.dispose();
    finish({ success: true, targetIndex: 0 });
    await operation;
    assert.deepEqual(item.records, []);
});

test("an explicit cancelled install cannot select or notify and still permits a separate quit", async () => {
    const item = fixture();
    item.dependencies.download = async () => ({ success: false, cancelled: true, message: "cancelled" });
    item.dependencies.actions.quit = async () => item.records.push(["quit"]);
    await item.owner.open(["clash://install-config?url=https%3A%2F%2Ffixture.test%2Fa", "clash://quit"]);
    assert.deepEqual(item.records, [["quit"]]);
});

test("a deep link waits for the downloaded identity to be applied and saved before notifying, and shortcuts detach", async () => {
    const item = fixture();
    let accept;
    item.dependencies.actions.selectProfile = () => assert.fail("must not save an index before Core");
    item.dependencies.actions.refresh = (candidate) => {
        item.records.push(["refresh", candidate]);
        return new Promise((resolve) => {
            accept = resolve;
        });
    };
    const operation = item.owner.open(["clash://install-config?url=https%3A%2F%2Ffixture.test%2Fa"]);
    await new Promise(setImmediate);
    const applied = ["refresh", { time: "a.yaml", url: "https://fixture.test/a", directory: "profiles" }];
    assert.deepEqual(item.records, [applied]);
    accept({ success: true });
    await operation;
    assert.deepEqual(item.records, [applied, ["downloaded", "applied"]]);
    item.owner.shortcuts();
    item.owner.shortcuts();
    assert.ok(item.keys.size > 0);
    assert.equal(item.keys.get("command+w,ctrl+w")({ target: { closest: () => null } }), false);
    item.owner.dispose();
    assert.equal(item.keys.size, 0);
});

test("protocol downloads cannot apply a replacement directory, core, newer selection, or duplicate identity", async () => {
    const args = ["clash://install-config?url=https%3A%2F%2Ffixture.test%2Fa"];
    for (const fault of ["folder", "core", "selection", "url", "missing", "overlap", "reorder"]) {
        const item = fixture(),
            { state, records, owner, dependencies } = item;
        let complete;
        const download = dependencies.download;
        dependencies.download = () =>
            new Promise((resolve) => {
                complete = resolve;
            });
        const pending = owner.open(args);
        if (fault === "folder") state.folder = "other";
        if (fault === "core") state.coreRevision++;
        if (fault === "selection") state.applyRevision++;
        if (fault === "url") state.files[0].url = "https://other.invalid";
        if (fault === "reorder") state.files.unshift({ time: "b.yaml", url: state.files[0].url });
        if (fault === "overlap") {
            dependencies.download = download;
            await owner.open(args);
        }
        complete({ success: true, targetIndex: 0, targetTime: fault === "missing" ? undefined : "a.yaml" });
        await pending;
        if (["reorder", "overlap"].includes(fault)) {
            assert.deepEqual(records, [
                ["refresh", { time: "a.yaml", url: "https://fixture.test/a", directory: "profiles" }],
                ["downloaded", "applied"]
            ]);
        } else if (["folder", "core"].includes(fault)) assert.deepEqual(records, []);
        else assert.deepEqual(records, [["downloaded", "deferred"]]);
    }
});

test("dashboard readiness is published once after its protocol and exit listeners are bound", () => {
    const item = fixture(),
        ready = [];
    item.ipc.send = (channel, ...args) => {
        if (channel !== IPC_CHANNELS.APPLICATION_READY) return;
        ready.push(args);
        assert.equal(item.ipc.listenerCount(IPC_CHANNELS.APP_OPEN), 1);
        assert.equal(item.ipc.listenerCount(IPC_CHANNELS.APP_EXIT), 1);
        assert.equal(item.ipc.listenerCount(IPC_CHANNELS.WINDOW_EVENT), 1);
    };
    item.owner.bind();
    item.owner.bind();
    assert.deepEqual(ready, [[]]);
    item.owner.dispose();
    item.owner.bind();
    assert.deepEqual(ready, [[]]);
});

test("online cannot reapply after a new selection, interface-triggered refresh, busy service, or retired session", async () => {
    for (const change of ["none", "apply", "core", "folder", "busy", "retire"]) {
        const h = fixture();
        let online;
        h.dependencies.events.online = (callback) => {
            online = callback;
        };
        h.dependencies.actions.detectInterface = async () => {
            if (change === "apply") h.state.applyRevision++;
            if (change === "core") h.state.coreRevision++;
            if (change === "folder") h.state.folder = "other";
            if (change === "busy") h.state.serviceBusy = true;
            if (change === "retire") h.owner.dispose();
        };
        h.owner.network();
        await online();
        assert.deepEqual(h.records, change === "none" ? [["refresh", undefined]] : []);
    }
});
