"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { HomeDesktopObservers } = require("../../main/src/renderer/features/home/desktop-observers");

function fixture() {
    const sends = [],
        actions = [];
    const snapshot = { controller: 0, secret: "", settings: {}, menuItems: [], mode: "rule" };
    const dependencies = {
        state: {
            read: () => snapshot,
            route() {},
            clearUpdateFailures() {},
            menu() {}
        },
        actions: {
            publishOperation() {},
            tray: () => actions.push("tray"),
            proxyReset() {},
            rebindScript() {},
            mode() {},
            clearAds() {}
        },
        view: { font() {} },
        scheduler: { pauseAll() {}, resumeAll() {} },
        ipc: { send: (...args) => sends.push(args), invoke: async () => {} },
        yaml: { parse: JSON.parse },
        systemProxyStatus: "proxy"
    };
    return { owner: new HomeDesktopObservers(dependencies), dependencies, snapshot, sends, actions };
}

test("controller publication tracks port and secret changes without creating raw HTTP observers", () => {
    const item = fixture();
    item.owner.controllerChanged();
    assert.deepEqual(item.sends, []);
    item.snapshot.controller = 9090;
    item.owner.controllerChanged();
    item.snapshot.secret = "fixture-preference";
    item.owner.controllerChanged();
    assert.deepEqual(item.sends, [
        ["clash-core-info", { port: 9090, secret: "" }],
        ["clash-core-info", { port: 9090, secret: "fixture-preference" }]
    ]);
    item.owner.dispose();
    item.snapshot.controller = 9091;
    item.owner.controllerChanged();
    assert.equal(item.sends.length, 2);
});

test("desktop watch adapters publish controller configuration immediately and after either field changes", () => {
    const item = fixture();
    const { createDesktopWatchOptions } = require("../../main/src/renderer/features/home/desktop-observers-adapter");
    const watches = createDesktopWatchOptions(() => item.owner);
    assert.equal(watches.controllerPort.immediate, true);
    assert.equal(watches.clashAxiosClient, undefined);
    item.snapshot.controller = 9090;
    watches.controllerPort.handler.call({});
    item.snapshot.secret = "fixture-preference";
    watches.secret.call({});
    assert.equal(item.sends.length, 2);
    assert.equal(item.sends[1][1].secret, "fixture-preference");
});

test("certificate preference failures close only the malformed allow-list", () => {
    const item = fixture();
    item.snapshot.settings = {
        unsafeURLsText: "malformed",
        unsafeURLOriginsText: '{"origins":["https://fixture.test",7]}',
        allowHttpExternalLinks: false
    };
    item.owner.certificateChanged();
    assert.deepEqual(item.sends, [["set-allow-unsafe-urls", [], ["https://fixture.test"], false]]);
});

test("late tray creation cannot publish an icon after observer teardown", async () => {
    const item = fixture();
    let finish;
    item.dependencies.ipc.invoke = () =>
        new Promise((resolve) => {
            finish = resolve;
        });
    const operation = item.owner.trayVisibilityChanged(false);
    item.owner.dispose();
    finish();
    await operation;
    assert.deepEqual(item.actions, []);
});
