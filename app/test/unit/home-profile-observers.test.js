"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { HomeProfileObservers } = require("../../main/src/renderer/features/home/profile-observers");

function pending() {
    let resolve;
    const promise = new Promise((answer) => {
        resolve = answer;
    });
    return { promise, resolve };
}

function fixture() {
    const records = [];
    const state = {
        initializing: false,
        launching: false,
        restoring: false,
        detecting: false,
        serviceBusy: false,
        mixin: false,
        tun: false,
        connMode: true,
        profiles: { index: 0, files: [{ time: "local.yml" }] }
    };
    const dependencies = {
        state: {
            read: () => state,
            modeTask: (task) => records.push(["task", task]),
            launched: () => records.push(["launched"])
        },
        actions: {
            refresh: async () => records.push(["refresh"]),
            recoverPort: async () => records.push(["recover"]),
            tray() {},
            proxy() {},
            closeConnections: async () => {},
            changeProfile: async (index, profile) => records.push(["persist", index, profile])
        },
        ipc: { send() {} },
        connectedStatus: "connected",
        report() {}
    };
    return { owner: new HomeProfileObservers(dependencies), dependencies, state, records };
}

test("an older routing-mode connection cleanup cannot overwrite the newer mode", async () => {
    const item = fixture(),
        first = pending(),
        second = pending();
    let closes = 0;
    item.dependencies.actions.closeConnections = () => (++closes === 1 ? first.promise : second.promise);
    const older = item.owner.modeChanged("global");
    const newer = item.owner.modeChanged("rule");
    second.resolve();
    await newer;
    first.resolve();
    await older;
    assert.deepEqual(
        item.records.filter((record) => record[0] === "persist"),
        [["persist", 0, { time: "local.yml", mode: "rule" }]]
    );
});

test("mode persistence resolves the latest card identity after connection cleanup", async () => {
    const item = fixture(),
        close = pending();
    item.dependencies.actions.closeConnections = () => close.promise;
    const operation = item.owner.modeChanged("direct");
    item.state.profiles.files.unshift({ time: "new.yml" });
    item.state.profiles.index = 1;
    close.resolve();
    await operation;
    assert.deepEqual(
        item.records.filter((record) => record[0] === "persist"),
        [["persist", 1, { time: "local.yml", mode: "direct" }]]
    );
});

test("teardown blocks delayed mode persistence and connection-ready side effects", async () => {
    const item = fixture(),
        close = pending(),
        refresh = pending();
    item.dependencies.actions.closeConnections = () => close.promise;
    item.dependencies.actions.refresh = () => refresh.promise;
    const mode = item.owner.modeChanged("rule");
    const connection = item.owner.connectionChanged("connected");
    item.owner.dispose();
    close.resolve();
    refresh.resolve();
    await Promise.all([mode, connection]);
    assert.equal(
        item.records.some((record) => ["persist", "launched", "recover"].includes(record[0])),
        false
    );
});
