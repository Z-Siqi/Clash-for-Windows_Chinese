"use strict";
const test = require("node:test"),
    assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { registerWlanStatus } = require("../../main/src/main/features/network/register-wlan-status");
function fixture(initial) {
    const listeners = [],
        messages = [],
        released = [];
    let handler,
        stopped = 0;
    const makeOwner = () =>
        Object.assign(new EventEmitter(), { mainFrame: {}, send: (...args) => messages.push(args) });
    let owner = makeOwner();
    const stop = registerWlanStatus({
        getMainWindow: () => ({ webContents: owner }),
        ipcMain: {
            handle(_name, callback) {
                handler = callback;
            }
        },
        networkChangeMonitor: {
            subscribe(callback) {
                listeners.push(callback);
                initial?.(callback, owner);
                return () => released.push(callback);
            },
            stop() {
                stopped++;
            }
        }
    });
    return {
        listeners,
        messages,
        released,
        stop,
        get stopped() {
            return stopped;
        },
        get owner() {
            return owner;
        },
        event: () => ({ sender: owner, senderFrame: owner.mainFrame }),
        request: (event) => handler(event || { sender: owner, senderFrame: owner.mainFrame }),
        replace() {
            owner = makeOwner();
        }
    };
}
const changed = { type: "network", code: "network_interfaces_changed" };

test("WLAN subscriptions admit only the current dashboard and remain live across route changes", () => {
    const f = fixture();
    assert.throws(() => f.request({ sender: {}, senderFrame: {} }), /main frame/);
    assert.throws(() => f.request({ ...f.event(), senderFrame: {} }), /main frame/);
    assert.equal(f.listeners.length, 0);
    f.request();
    f.request();
    assert.equal(f.listeners.length, 1);
    f.owner.emit("did-start-loading");
    f.owner.emit("did-start-navigation", {}, "file:///fixture#/settings", true, true);
    f.listeners[0](null, changed);
    assert.deepEqual(f.messages, [["wlan-status-changed", changed]]);
    f.owner.emit("did-start-navigation", {}, "file:///fixture", false, true);
    assert.equal(f.released.length, 1);
    f.listeners[0](null, changed);
    assert.equal(f.messages.length, 1);
    f.stop();
    f.stop();
    assert.equal(f.stopped, 1);
});

test("old WLAN callbacks and documents cannot target or retire a replacement dashboard", () => {
    const f = fixture();
    f.request();
    const previous = f.owner;
    f.replace();
    f.request();
    assert.equal(f.released.length, 1);
    previous.emit("destroyed");
    f.listeners[0](null, changed);
    assert.deepEqual(f.messages, []);
    f.listeners[1](null, changed);
    assert.deepEqual(f.messages, [["wlan-status-changed", changed]]);
    assert.equal(f.released.length, 1);
    f.stop();
    assert.equal(f.released.length, 2);
});

test("WLAN native errors expose only a stable code and failed delivery retires owned polling", () => {
    const f = fixture();
    f.request();
    f.listeners[0](Object.assign(Error("private native diagnostic"), { detail: "private native state" }));
    assert.deepEqual(f.messages, [["wlan-status-listen-error", "CFW_NETWORK_MONITOR_UNAVAILABLE"]]);
    f.owner.send = () => {
        throw Error("retired native transport");
    };
    assert.doesNotThrow(() => f.listeners[0](null, changed));
    assert.equal(f.released.length, 1);
    f.stop();
    assert.equal(f.released.length, 1);
});

test("a synchronous first network event cannot strand a subscription whose dashboard delivery failed", () => {
    const f = fixture((callback, owner) => {
        owner.send = () => {
            throw Error("closed");
        };
        callback(null, changed);
    });
    f.request();
    assert.equal(f.released.length, 1);
    f.stop();
    assert.equal(f.released.length, 1);
});
