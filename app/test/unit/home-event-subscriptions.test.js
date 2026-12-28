"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { HomeEventSubscriptions } = require("../../main/src/renderer/features/home/event-subscriptions");
const { IPC_CHANNELS } = require("../../main/src/shared/core/ipc/contracts");

function fixture(t) {
    const ipc = new EventEmitter(),
        online = new Map(),
        keys = new Map(),
        timers = [],
        cleared = [];
    t.mock.method(global, "setInterval", (callback) => {
        const timer = { callback };
        timers.push(timer);
        return timer;
    });
    t.mock.method(global, "setTimeout", (callback) => {
        const timer = { callback };
        timers.push(timer);
        return timer;
    });
    t.mock.method(global, "clearInterval", (token) => cleared.push(token));
    t.mock.method(global, "clearTimeout", (token) => cleared.push(token));
    const errors = [];
    const owner = new HomeEventSubscriptions({
        ipcRenderer: ipc,
        mousetrap: { bind: (key, callback) => keys.set(key, callback), unbind: (key) => keys.delete(key) },
        window: {
            addEventListener: (event, callback) => online.set(event, callback),
            removeEventListener: (event) => online.delete(event)
        },
        onError: (error) => errors.push(error)
    });
    return { owner, ipc, online, keys, timers, cleared, errors };
}

test("Home lifetime preserves IPC event arguments and shortcut false results, then retires every surface", (t) => {
    const h = fixture(t),
        received = [];
    const event = { sender: "fixture" };
    const handler = Object.assign((...args) => received.push(args), { cancel: () => received.push("cancel") });
    h.owner.on(IPC_CHANNELS.WLAN_STATUS_CHANGED, handler);
    h.owner.online(() => received.push("online"));
    h.owner.bind("esc", () => false, "keydown");
    h.owner.interval(() => received.push("interval"), 100);
    h.owner.timeout(() => received.push("timeout"), 100);
    h.ipc.emit(IPC_CHANNELS.WLAN_STATUS_CHANGED, event, { code: "fixture" }, 7);
    assert.deepEqual(received[0], [event, { code: "fixture" }, 7]);
    assert.equal(h.keys.get("esc")(), false);
    const lateEvent = h.ipc.listeners(IPC_CHANNELS.WLAN_STATUS_CHANGED)[0];
    const lateOnline = h.online.get("online"),
        lateTimers = h.timers.map((timer) => timer.callback);
    h.owner.close();
    h.owner.close();
    assert.equal(h.ipc.listenerCount(IPC_CHANNELS.WLAN_STATUS_CHANGED), 0);
    assert.equal(h.online.size, 0);
    assert.equal(h.keys.size, 0);
    assert.equal(h.cleared.length, 2);
    lateEvent(event);
    lateOnline();
    for (const callback of lateTimers) callback();
    assert.equal(received.length, 2);
    assert.equal(received[1], "cancel");
    h.owner.interval(() => received.push("retired"), 100);
    assert.equal(h.timers.length, 2);
});

test("background callbacks keep running independently of page visibility and cleanup survives one failed remover", async (t) => {
    const h = fixture(t);
    let calls = 0,
        cancelled = 0;
    const handler = Object.assign(
        () => {
            calls++;
        },
        {
            cancel: () => {
                cancelled++;
            }
        }
    );
    h.owner.on(IPC_CHANNELS.POWER_EVENT, handler);
    h.owner.interval(async () => {
        calls++;
        throw Error("synthetic callback failure");
    }, 10);
    h.timers[0].callback();
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(calls, 1);
    assert.equal(h.errors.length, 1);
    t.mock.method(h.ipc, "removeListener", () => {
        throw Error("synthetic cleanup failure");
    });
    h.owner.close();
    assert.equal(cancelled, 1);
    assert.equal(h.cleared.length, 1);
    assert.equal(h.errors.length, 2);
});
