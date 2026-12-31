"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { registerClashApiIpc } = require("../../main/src/main/entry/register-clash-api-ipc");
const { createClashApiClient } = require("../../main/src/renderer/core/native/clash-api-client");

function harness(api, options = {}) {
    let handler, cancel;
    const mainFrame = {};
    const webContents = Object.assign(new EventEmitter(), { mainFrame });
    let owner = webContents;
    const event = { sender: webContents, senderFrame: mainFrame };
    const gateway = registerClashApiIpc({
        ipcMain: {
            handle(channel, callback) {
                assert.equal(channel, "clash-api");
                handler = callback;
            },
            on(channel, callback) {
                assert.equal(channel, "clash-api-cancel");
                cancel = callback;
            }
        },
        getMainWindow: () => ({ webContents: owner }),
        clashApi: api,
        ...options
    });
    return {
        handler,
        cancel,
        event,
        gateway,
        replaceOwner(value) {
            owner = value;
        }
    };
}

test("semantic controller IPC cannot override transport, endpoints or serialize Axios credentials", async () => {
    let received;
    const { handler, event } = harness({
        async getConfig(options) {
            received = options;
            return { status: 200, data: { mode: "rule" }, config: { privateTransportState: true }, request: {} };
        }
    });
    const result = await handler(event, "getConfig", {
        id: 1,
        args: [],
        options: {
            timeout: 1000,
            baseURL: "https://remote.test",
            headers: { unrelated: "header" },
            acceptAllStatus: true
        }
    });
    assert.deepEqual(result, { ok: true, value: { status: 200, data: { mode: "rule" } } });
    assert.equal(received.baseURL, undefined);
    assert.equal(received.headers, undefined);
    assert.equal(received.timeout, 1000);
    await assert.rejects(handler({ ...event, senderFrame: {} }, "getConfig", { id: 2, args: [] }), /main frame/);
    await assert.rejects(handler(event, "get", { id: 2, args: ["https://remote.test"] }), /Unsupported/);
    await assert.rejects(handler(event, "getProvider", { id: 2, args: ["../configs", "name"] }), /provider type/);
});

test("group delay uses only a checked name, HTTP target and bounded time budget", async () => {
    const seen = [];
    const { handler, event } = harness({
        testGroupDelay(name, options) {
            seen.push([name, options.timeout, options.params]);
            return { status: 200, data: { DIRECT: 3 } };
        }
    });
    const client = createClashApiClient({
        ipcRenderer: { invoke: (_channel, ...args) => handler(event, ...args) },
        isReady: () => true
    });
    const url = "http://127.0.0.1:11000/check";
    const call = (name, timeout, endpoint = url) =>
        client.testGroupDelay(name, { params: { url: endpoint, timeout, ignored: "unused" } });
    await assert.rejects(call("..", 2000));
    await assert.rejects(call("local", 0));
    await assert.rejects(call("local", 100000));
    await assert.rejects(call("local", 100, "file:///invalid"));
    assert.equal((await call("local", 2500)).data.DIRECT, 3);
    assert.deepEqual(seen, [["local", 3500, { timeout: 2500, url }]]);
});

test("live rule writes are validated and ordered after profile replacement through IPC", async () => {
    const calls = [];
    let finish;
    const { handler, event } = harness({
        async putConfig() {
            calls.push("apply");
            await new Promise((resolve) => {
                finish = resolve;
            });
            return { status: 204 };
        },
        async setRuleDisabled(rule, disabled, options) {
            calls.push([rule, disabled, options.timeout]);
            return { status: 204 };
        }
    });
    const rule = { index: 0, type: "Match", payload: "", proxy: "DIRECT" };
    for (const invalid of [
        [{ ...rule, index: -1 }, true],
        [{ ...rule, index: 0.5 }, true],
        [rule, 1],
        [{ index: 1 }, false]
    ])
        await assert.rejects(handler(event, "setRuleDisabled", { id: 3, args: invalid }), /Invalid live rule/);
    const client = createClashApiClient({
        ipcRenderer: { invoke: (_channel, ...args) => handler(event, ...args) },
        isReady: () => true
    });
    const apply = client.putConfig({ payload: "example" });
    const change = client.setRuleDisabled({ ...rule, extra: { hitCount: 0 } }, true, { timeout: 0 });
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, ["apply"]);
    finish();
    await Promise.all([apply, change]);
    assert.deepEqual(calls, ["apply", [rule, true, 10000]]);
});

test("UI reload retires old replies and serializes an accepted PUT before the new page's configuration", async () => {
    let handler, resolveOld;
    const calls = [],
        applied = [],
        sender = Object.assign(new EventEmitter(), { mainFrame: {} });
    const event = { sender, senderFrame: sender.mainFrame };
    registerClashApiIpc({
        ipcMain: {
            on() {},
            handle(_channel, action) {
                handler = action;
            }
        },
        getMainWindow: () => ({ webContents: sender }),
        onConfigApplied: (config) => applied.push(config.payload),
        clashApi: {
            async putConfig(config, options) {
                assert.ok(options.timeout > 0, "an obsolete PUT cannot block the next page indefinitely");
                calls.push(config.payload);
                if (config.payload === "old")
                    await new Promise((resolve) => {
                        resolveOld = resolve;
                    });
                return { status: 204 };
            }
        }
    });
    const old = handler(event, "putConfig", { id: 1, args: [{ payload: "old" }], options: { timeout: 0 } });
    await Promise.resolve();
    await Promise.resolve();
    const queued = handler(event, "putConfig", { id: 2, args: [{ payload: "old-queued" }] });
    sender.emit("did-start-navigation", {}, "file:///fixture", false, true);
    const fresh = handler(event, "putConfig", { id: 1, args: [{ payload: "new" }] });
    resolveOld();
    assert.equal((await old).error.code, "ERR_CANCELED");
    assert.equal((await queued).error.code, "ERR_CANCELED");
    assert.equal((await fresh).ok, true);
    assert.deepEqual(calls, ["old", "new"]);
    assert.deepEqual(applied, ["new"]);
});

test("semantic controller client carries cancellation across IPC and balances request state", async () => {
    const changes = [];
    const { handler, cancel, event } = harness({
        getConfig({ signal }) {
            return new Promise((_resolve, reject) =>
                signal.addEventListener("abort", () => reject({ code: "ERR_CANCELED", config: {} }), { once: true })
            );
        }
    });
    const client = createClashApiClient({
        isReady: () => true,
        onRequestChange: (value) => changes.push(value),
        ipcRenderer: {
            invoke: (channel, operation, request) => handler(event, operation, request),
            send: (channel, id) => cancel(event, id)
        }
    });
    const abort = new AbortController();
    const pending = client.getConfig({ signal: abort.signal });
    abort.abort();
    await assert.rejects(pending, (error) => error.code === "ERR_CANCELED" && error.__CANCEL__ === true);
    assert.deepEqual(changes, [1, -1]);
});

test("controller failures return bounded public error fields instead of request configuration", async () => {
    const { handler, event } = harness({
        async getVersion() {
            throw { code: "ECONNREFUSED", config: { private: true }, message: "sensitive request diagnostic" };
        }
    });
    const result = await handler(event, "getVersion", { id: 1, args: [] });
    assert.equal(result.error.message, "Controller request failed");
    assert.equal(result.error.code, "ECONNREFUSED");
    assert.equal(Object.hasOwn(result.error, "config"), false);
});

test("a replacement dashboard cannot overtake an accepted PUT or receive the previous owner's replies", async () => {
    let finishOld, finishRead, accepted;
    const started = new Promise((resolve) => {
        accepted = resolve;
    });
    const calls = [],
        applied = [],
        activity = [];
    const fixture = harness(
        {
            async putConfig(config) {
                calls.push(config.payload);
                if (config.payload === "old") {
                    accepted();
                    await new Promise((resolve) => {
                        finishOld = resolve;
                    });
                }
                return { status: 204 };
            },
            async getConfig() {
                return new Promise((resolve) => {
                    finishRead = resolve;
                });
            }
        },
        {
            onConfigApplied: (value) => applied.push(value.payload),
            activity: {
                begin() {
                    activity.push(1);
                    return () => activity.push(-1);
                }
            }
        }
    );
    const old = fixture.handler(fixture.event, "putConfig", { id: 1, args: [{ payload: "old" }] });
    await started;
    const obsoleteQueued = fixture.handler(fixture.event, "putConfig", { id: 2, args: [{ payload: "obsolete" }] });
    const oldRead = fixture.handler(fixture.event, "getConfig", { id: 3, args: [] });
    const nextOwner = Object.assign(new EventEmitter(), { mainFrame: {} });
    fixture.replaceOwner(nextOwner);
    const nextEvent = { sender: nextOwner, senderFrame: nextOwner.mainFrame };
    const fresh = fixture.handler(nextEvent, "putConfig", { id: 1, args: [{ payload: "new" }] });
    fixture.cancel(fixture.event, 1);
    fixture.event.sender.emit("destroyed");
    await new Promise(setImmediate);
    assert.deepEqual(calls, ["old"], "the core write barrier belongs to the gateway across window replacement");
    finishRead({ status: 200, data: { mode: "rule" } });
    assert.equal((await oldRead).error.code, "ERR_CANCELED");
    finishOld();
    assert.equal((await old).error.code, "ERR_CANCELED");
    assert.equal((await obsoleteQueued).error.code, "ERR_CANCELED");
    assert.equal((await fresh).ok, true);
    assert.deepEqual(calls, ["old", "new"]);
    assert.deepEqual(applied, ["new"]);
    assert.equal(
        activity.reduce((total, value) => total + value, 0),
        0
    );
});

test("failed applies release the queue and duplicate or cancelled identities cannot execute twice", async () => {
    let finish, accepted;
    const started = new Promise((resolve) => {
        accepted = resolve;
    });
    const calls = [],
        applied = [];
    const fixture = harness(
        {
            async putConfig(value) {
                calls.push(value);
                if (value === "fail") {
                    accepted();
                    await new Promise((resolve) => {
                        finish = resolve;
                    });
                    throw null;
                }
                return { status: 204 };
            }
        },
        { onConfigApplied: (value) => applied.push(value) }
    );
    const first = fixture.handler(fixture.event, "putConfig", { id: 1, args: ["fail"] });
    await started;
    await assert.rejects(fixture.handler(fixture.event, "putConfig", { id: 1, args: ["duplicate"] }), /identity/);
    const cancelled = fixture.handler(fixture.event, "putConfig", { id: 2, args: ["cancelled"] });
    fixture.cancel(fixture.event, 2);
    const next = fixture.handler(fixture.event, "putConfig", { id: 3, args: [null] });
    finish();
    assert.deepEqual((await first).error, {
        message: "Controller request failed",
        code: undefined,
        response: undefined
    });
    assert.equal((await cancelled).error.code, "ERR_CANCELED");
    assert.equal((await next).ok, true);
    assert.deepEqual(calls, ["fail", null]);
    assert.deepEqual(
        applied,
        [null],
        "every accepted configuration resets provider grants, including path or invalid payloads"
    );
});

test("controller completion checks the live frame and application shutdown retires requests", async () => {
    let finish, signal;
    const app = new EventEmitter();
    const fixture = harness(
        {
            getVersion(options) {
                signal = options.signal;
                return new Promise((resolve) => {
                    finish = resolve;
                });
            }
        },
        { app }
    );
    const stale = fixture.handler(fixture.event, "getVersion", { id: 1, args: [] });
    fixture.event.sender.mainFrame = {};
    finish({ status: 200 });
    assert.equal((await stale).error.code, "ERR_CANCELED");
    const event = { sender: fixture.event.sender, senderFrame: fixture.event.sender.mainFrame };
    const pending = fixture.handler(event, "getVersion", { id: 2, args: [] });
    app.emit("will-quit");
    assert.equal(signal.aborted, true);
    finish({ status: 200 });
    assert.equal((await pending).error.code, "ERR_CANCELED");
    fixture.gateway.close();
    await assert.rejects(fixture.handler(event, "getVersion", { id: 3, args: [] }), /main frame/);
});

test("a route change cannot cancel a controller operation accepted by the same document", async () => {
    let finish;
    const f = harness({
        getConfig: () =>
            new Promise((resolve) => {
                finish = resolve;
            })
    });
    const pending = f.handler(f.event, "getConfig", { id: 1, args: [] });
    f.event.sender.emit("did-start-loading");
    f.event.sender.emit("did-start-navigation", {}, "file:///fixture#/settings", true, true);
    finish({ status: 200, data: { mode: "rule" } });
    assert.equal((await pending).ok, true);
});
