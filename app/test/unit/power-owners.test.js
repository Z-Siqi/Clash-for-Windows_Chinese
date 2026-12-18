"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { registerPowerMonitor } = require("../../main/src/main/features/power/register-power-monitor");
const { registerShutdownHandler } = require("../../main/src/main/features/power/register-shutdown-handler");
const { registerPowerSaveIpc } = require("../../main/src/main/features/power/register-power-save-ipc");

test("sleep transition relay tolerates missing windows and disposes native bindings", () => {
    const powerMonitor = new EventEmitter(),
        app = new EventEmitter(),
        messages = [];
    let window;
    registerPowerMonitor({ app, powerMonitor, getMainWindow: () => window });
    powerMonitor.emit("suspend");
    window = { webContents: { send: (...args) => messages.push(args) }, isDestroyed: () => false };
    powerMonitor.emit("resume");
    assert.deepEqual(messages, [["power-event", "resume"]]);
    window.isDestroyed = () => true;
    powerMonitor.emit("suspend");
    app.emit("will-quit");
    assert.equal(powerMonitor.eventNames().length, 0);
    powerMonitor.emit("resume");
    assert.equal(messages.length, 1);
});

test("repeated OS shutdown events share one renderer request and fallback deadline", () => {
    const powerMonitor = new EventEmitter(),
        app = Object.assign(new EventEmitter(), {
            quit() {
                quits++;
            }
        });
    const messages = [],
        callbacks = [],
        timers = new Set();
    let quits = 0,
        prevented = 0,
        unmaximized = 0;
    const window = {
        webContents: { send: (...args) => messages.push(args) },
        isMaximized: () => true,
        unmaximize() {
            unmaximized++;
        }
    };
    registerShutdownHandler({
        app,
        powerMonitor,
        getMainWindow: () => window,
        setTimeoutFn(callback, delay) {
            assert.equal(delay, 5000);
            callbacks.push(callback);
            timers.add(callback);
            return callback;
        },
        clearTimeoutFn(timer) {
            timers.delete(timer);
        }
    });
    const event = {
        preventDefault() {
            prevented++;
        }
    };
    powerMonitor.emit("shutdown", event);
    powerMonitor.emit("shutdown", event);
    assert.equal(prevented, 2);
    assert.deepEqual(messages, [["app-exit"]]);
    assert.equal(callbacks.length, 1);
    callbacks[0]();
    assert.equal(quits, 1);
    assert.equal(unmaximized, 1);
    assert.equal(app.isQuiting, true);
    app.emit("will-quit");
    callbacks[0]();
    assert.equal(quits, 1);
    assert.equal(powerMonitor.listenerCount("shutdown"), 0);
});

test("shutdown disposal cancels a fallback and late callbacks cannot quit again", () => {
    const powerMonitor = new EventEmitter(),
        app = Object.assign(new EventEmitter(), {
            quit() {
                quits++;
            }
        });
    let callback,
        cancelled,
        quits = 0;
    const window = { webContents: { send() {} }, isMaximized: () => false, unmaximize() {} };
    registerShutdownHandler({
        app,
        powerMonitor,
        getMainWindow: () => window,
        setTimeoutFn(run) {
            callback = run;
            return 42;
        },
        clearTimeoutFn(timer) {
            cancelled = timer;
        }
    });
    powerMonitor.emit("shutdown", { preventDefault() {} });
    app.emit("will-quit");
    assert.equal(cancelled, 42);
    callback();
    assert.equal(quits, 0);
});

test("shutdown without a live dashboard falls back immediately without native handle access", () => {
    const powerMonitor = new EventEmitter(),
        app = {
            quit() {
                quits++;
            }
        };
    let quits = 0;
    const owner = registerShutdownHandler({
        app,
        powerMonitor,
        getMainWindow: () => null,
        setTimeoutFn() {
            assert.fail("No renderer can finish cleanup");
        }
    });
    powerMonitor.emit("shutdown", { preventDefault() {} });
    assert.equal(quits, 1);
    assert.equal(app.isQuiting, true);
    owner.dispose();
});

test("dashboard blockers stop only owned handles and reload releases remaining reservations", () => {
    const app = new EventEmitter(),
        webContents = new EventEmitter(),
        handlers = {},
        calls = [];
    let sequence = 10;
    const blockers = registerPowerSaveIpc({
        app,
        getMainWindow: () => ({ webContents }),
        ipcMain: {
            handle(channel, callback) {
                handlers[channel] = callback;
            }
        },
        powerSaveBlocker: {
            start(type) {
                calls.push(["start", type]);
                return ++sequence;
            },
            stop(id) {
                calls.push(["stop", id]);
            }
        }
    });
    const invoke = (operation, ...args) => handlers.powerSaveBlocker({}, operation, ...args);
    const first = invoke("start", "prevent-app-suspension"),
        second = invoke("start", "prevent-display-sleep");
    invoke("stop", 999);
    invoke("stop", first);
    invoke("stop", first);
    assert.deepEqual(
        calls.filter((call) => call[0] === "stop"),
        [["stop", first]]
    );
    webContents.emit("did-start-navigation", {}, "file:///fixture", false, true);
    assert.deepEqual(
        calls.filter((call) => call[0] === "stop"),
        [
            ["stop", first],
            ["stop", second]
        ]
    );
    const third = invoke("start", "prevent-app-suspension");
    app.emit("will-quit");
    blockers.close();
    assert.deepEqual(calls.at(-1), ["stop", third]);
    assert.throws(() => invoke("start", "prevent-app-suspension"), /closed/);
});

test("blocker lifetimes attach after window creation and old windows cannot release replacement handles", () => {
    let owner,
        sequence = 0;
    const handlers = {},
        stopped = [];
    registerPowerSaveIpc({
        getMainWindow: () => (owner ? { webContents: owner } : null),
        ipcMain: {
            handle(channel, callback) {
                handlers[channel] = callback;
            }
        },
        powerSaveBlocker: { start: () => ++sequence, stop: (id) => stopped.push(id) }
    });
    owner = new EventEmitter();
    const first = handlers.powerSaveBlocker({}, "start", "prevent-app-suspension");
    owner.emit("did-start-navigation", {}, "file:///fixture#/connections", true, true);
    assert.deepEqual(stopped, []);
    owner.emit("did-start-navigation", {}, "file:///fixture", false, true);
    assert.deepEqual(stopped, [first]);
    const previous = owner;
    owner = new EventEmitter();
    const next = handlers.powerSaveBlocker({}, "start", "prevent-app-suspension");
    previous.emit("destroyed");
    assert.deepEqual(stopped, [first]);
    owner.emit("destroyed");
    assert.deepEqual(stopped, [first, next]);
});
