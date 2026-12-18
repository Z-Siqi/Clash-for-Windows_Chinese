"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { HomeDesktopSession } = require("../../main/src/renderer/features/home/desktop-session");
const { HomeSubscriptions } = require("../../main/src/renderer/features/home/subscriptions");
const { IPC_CHANNELS } = require("../../main/src/shared/core/ipc/contracts");

function fixture() {
    const ipc = new EventEmitter(),
        records = [],
        keys = new Map();
    ipc.send = () => {};
    ipc.invoke = async () => {};
    const events = new HomeSubscriptions({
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
            selectProfile: async (index) => records.push(["select", index]),
            refresh: async () => records.push(["refresh"]),
            detectInterface: async () => {},
            ssid: async () => {}
        },
        view: {
            navigate: async (path) => records.push(["navigate", path]),
            downloaded: () => records.push(["downloaded"])
        },
        download: async () => ({ success: true, targetIndex: 0 }),
        debounce: (handler) => handler,
        report() {}
    };
    return { owner: new HomeDesktopSession(dependencies), dependencies, ipc, events, records, state, keys };
}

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

test("deep-link selection waits for durable publication before applying and keyboard cleanup is complete", async () => {
    const item = fixture();
    let accept;
    item.dependencies.actions.selectProfile = () =>
        new Promise((resolve) => {
            accept = resolve;
        });
    const operation = item.owner.open(["clash://install-config?url=https%3A%2F%2Ffixture.test%2Fa"]);
    await new Promise(setImmediate);
    assert.deepEqual(item.records, [["downloaded"]]);
    accept();
    await operation;
    assert.deepEqual(item.records, [["downloaded"], ["refresh"]]);
    item.owner.shortcuts();
    item.owner.shortcuts();
    assert.ok(item.keys.size > 0);
    assert.equal(item.keys.get("command+w,ctrl+w")({ target: { closest: () => null } }), false);
    item.owner.dispose();
    assert.equal(item.keys.size, 0);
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
