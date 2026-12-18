"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
    SettingsStateController
} = require("../../main/src/renderer/features/application-state/settings-state-controller");
const { createSettingsProxy } = require("../../main/src/renderer/features/settings/settings-proxy");

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}
function fixture(saveAsync = async () => {}) {
    const state = {
        clashPath: "isolated-home",
        settings: { proxyCore: "clash", first: 0, second: 0, nested: { value: 1 } }
    };
    const writes = [],
        published = [];
    const owner = new SettingsStateController({
        clone: structuredClone,
        repository: {
            loadAsync: async () => ({ loaded: true }),
            async saveAsync(home, value) {
                writes.push(structuredClone(value));
                await saveAsync(home, value);
            }
        }
    });
    const context = {
        state,
        commit(_name, { obj }) {
            state.settings = obj;
            published.push(structuredClone(obj));
        }
    };
    return { state, owner, context, writes, published };
}

test("queued settings patches merge against confirmed state and do not publish before durable success", async () => {
    const gate = deferred(),
        entered = deferred();
    let saves = 0;
    const h = fixture(async () => {
        if (++saves === 1) {
            entered.resolve();
            await gate.promise;
        }
    });
    const first = h.owner.run(h.context, "patch", { obj: { first: 1 } });
    const second = h.owner.run(h.context, "patch", { obj: { second: 2 } });
    let flushed = false;
    const flush = h.owner.flush().then(() => {
        flushed = true;
    });
    await entered.promise;
    assert.equal(h.state.settings.first, 0);
    assert.equal(h.state.settings.second, 0);
    assert.equal(flushed, false);
    assert.equal(h.writes.length, 1);
    gate.resolve();
    await Promise.all([first, second, flush]);
    assert.deepEqual(
        h.published.map((value) => [value.first, value.second]),
        [
            [1, 0],
            [1, 2]
        ]
    );
    assert.equal(h.state.settings.proxyCore, "clash");
});

test("a failed edit leaves confirmed state intact, blocks dependent flush and permits a successful retry", async () => {
    let failing = true;
    const h = fixture(async () => {
        if (failing) throw Error("synthetic private settings bytes");
    });
    const before = structuredClone(h.state.settings);
    await assert.rejects(
        h.owner.run(h.context, "patch", { obj: { first: 3 } }),
        (error) => error.code === "CFW_SETTINGS_PERSIST_FAILED" && !error.message.includes("private")
    );
    assert.deepEqual(h.state.settings, before);
    assert.deepEqual(h.published, []);
    await assert.rejects(h.owner.flush(), { code: "CFW_SETTINGS_PERSIST_FAILED" });
    failing = false;
    await h.owner.run(h.context, "patch", { obj: { second: 4 } });
    await h.owner.flush();
    assert.equal(h.state.settings.first, 0);
    assert.equal(h.state.settings.second, 4);
});

test("async settings proxies expose only confirmed values, isolate nested reads and report failed writes", async () => {
    const gate = deferred(),
        entered = deferred();
    const failures = [];
    let failing = false;
    const h = fixture(async () => {
        entered.resolve();
        await gate.promise;
        if (failing) throw Error("private preference data");
    });
    const proxy = createSettingsProxy({
        getSettings: () => h.state.settings,
        cloneDeep: structuredClone,
        patchSettings: (obj) => h.owner.run(h.context, "patch", { obj }),
        onError: (error) => failures.push(error.code)
    });
    proxy.first = 2;
    await entered.promise;
    assert.equal(proxy.first, 0);
    proxy.nested.value = 9;
    assert.equal(h.state.settings.nested.value, 1);
    proxy.second = 3;
    gate.resolve();
    await h.owner.flush();
    assert.equal(proxy.first, 2);
    assert.equal(proxy.second, 3);
    assert.equal({ ...proxy }.second, 3);
    failing = true;
    proxy.first = 9;
    await assert.rejects(h.owner.flush(), { code: "CFW_SETTINGS_PERSIST_FAILED" });
    await new Promise(setImmediate);
    assert.equal(proxy.first, 2);
    assert.deepEqual(failures, ["CFW_SETTINGS_PERSIST_FAILED"]);
});

test("a retired data directory cannot publish an old pending settings snapshot", async () => {
    const gate = deferred(),
        entered = deferred();
    const h = fixture(async () => {
        entered.resolve();
        await gate.promise;
    });
    const saving = h.owner.run(h.context, "patch", { obj: { first: 1 } });
    await entered.promise;
    h.state.clashPath = "replacement-home";
    gate.resolve();
    assert.equal(await saving, false);
    assert.equal(h.state.settings.first, 0);
    assert.deepEqual(h.published, []);
});
