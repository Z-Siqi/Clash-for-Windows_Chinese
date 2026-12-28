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

test("a connected restart while suspended releases its launch guard and defers only the profile reload", async () => {
    const h = fixture();
    Object.assign(h.state, { suspended: true, launching: true, connected: true });
    h.dependencies.actions.ready = async () => true;
    await h.owner.connectionChanged("connected");
    assert.deepEqual(h.records, [["launched"], ["recover"]]);
    h.state.suspended = false;
    await h.owner.resumed(false);
    assert.deepEqual(h.records, [["launched"], ["recover"], ["refresh"]]);
});

test("a wake remains visible to proxy polls but defers independent network refreshes only during the probe", async () => {
    const h = fixture(),
        ready = pending(),
        apply = pending();
    h.state.connected = true;
    h.dependencies.actions.ready = () => ready.promise;
    h.dependencies.actions.refresh = async () => {
        h.records.push(["refresh"]);
        if (h.records.length === 1) await apply.promise;
    };
    const waking = h.owner.resumed(false);
    await h.owner.networkRefresh();
    assert.deepEqual(h.records, []);
    ready.resolve(true);
    await new Promise(setImmediate);
    assert.deepEqual(h.records, [["refresh"]]);
    assert.equal(h.owner.wakePending, true);
    await h.owner.networkRefresh();
    assert.deepEqual(h.records, [["refresh"], ["refresh"]]);
    apply.resolve();
    await waking;
    assert.equal(h.owner.wakePending, false);
});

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

test("failure to close connections warns once without losing the accepted mode or repeating cleanup", async () => {
    const { createHomeProfileObservers } = require("../../main/src/renderer/features/home/profile-observers-adapter");
    const { createTranslator } = require("../../main/src/shared/core/i18n/language");
    for (const result of ["lost", "rejected", "closed", "disabled", "retired", "restoring", "save failed"]) {
        let closes = 0;
        const writes = [],
            warnings = [];
        const labels = createTranslator(result === "lost" ? "zh-CN" : "en-US");
        const home = {
            settings: { connMode: result !== "disabled" },
            profilesPath: "fixture",
            coreRunRevision: 1,
            profileApplyRevision: 1,
            profiles: { index: 0, files: [{ time: "a.yml" }] },
            profileActivation: { phase: "applied", runningTime: "a.yml", directory: "fixture", coreRevision: 1 },
            applyingProfileMode: result === "restoring",
            updateTrayIcon() {},
            clashApi: {
                async closeConnections() {
                    closes++;
                    if (result === "closed") return { status: 204 };
                    if (result === "rejected") return { status: 503 };
                    throw Error("private cleanup failure");
                }
            },
            async patchProfile({ time, patch, current }) {
                writes.push([time, patch.mode, current()]);
                return result !== "save failed";
            }
        };
        const owner = createHomeProfileObservers(home, {
            electron: { ipcRenderer: { send() {} } },
            getLanguage: () => labels,
            notify: (...args) => warnings.push(args)
        });
        const task = owner.modeChanged("direct");
        if (result === "retired") home.coreRunRevision++;
        assert.equal(home.modeChangeTask, task);
        assert.equal(await task, result === "restoring" ? undefined : !["save failed", "retired"].includes(result));
        assert.equal(closes, result === "disabled" ? 0 : 1);
        assert.deepEqual(writes, ["retired", "restoring"].includes(result) ? [] : [["a.yml", "direct", true]]);
        assert.deepEqual(
            warnings,
            ["disabled", "closed", "retired"].includes(result)
                ? []
                : [[labels.error(), labels.profileCleanupWarning(), { silent: false }]]
        );
    }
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

test("a late mode cleanup cannot copy a preference to another card, directory, core or A to B to A generation", async () => {
    for (const retire of [
        (state) => {
            state.profiles.files.push({ time: "other.yml" });
            state.profiles.index = 1;
        },
        (state) => {
            state.directory = "other";
        },
        (state) => {
            state.profiles.files[state.profiles.index].url = "replacement";
        },
        (state) => {
            state.coreRevision = 2;
        },
        (state) => {
            state.api = {};
        },
        (state) => {
            state.controller = 9012;
        },
        (state) => {
            state.applyRevision = 3;
        },
        (state) => {
            state.applying = true;
        }
    ]) {
        const item = fixture(),
            close = pending();
        item.dependencies.actions.closeConnections = () => close.promise;
        const action = item.owner.modeChanged("direct");
        retire(item.state);
        close.resolve();
        await action;
        assert.equal(
            item.records.some(([event]) => event === "persist"),
            false
        );
    }
});
