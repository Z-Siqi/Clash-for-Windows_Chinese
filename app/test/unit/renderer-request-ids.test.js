"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { RequestIds } = require("../../main/src/renderer/core/native/request-ids");
const { createCoreLifecycleClient } = require("../../main/src/renderer/core/native/core-lifecycle-client");
const { createCoreStreamClient } = require("../../main/src/renderer/core/native/core-stream-client");
const { createCoreConfigClient } = require("../../main/src/renderer/core/native/core-config-client");

test("client IDs remain unique across instances and client types in one realm", async () => {
    const events = new Map();
    const ids = [];
    const ipc = {
        on(channel, listener) {
            if (!events.has(channel)) events.set(channel, new Set());
            events.get(channel).add(listener);
        },
        removeListener(channel, listener) {
            events.get(channel)?.delete(listener);
        },
        async invoke(channel, operation, request) {
            if (request?.id) ids.push(request.id);
            if (request?.requestId) ids.push(request.requestId);
            return channel === "core-config" ? { ok: true } : {};
        }
    };
    const lifecycle = createCoreLifecycleClient({ ipcRenderer: ipc });
    const other = createCoreLifecycleClient({ ipcRenderer: ipc });
    const streams = createCoreStreamClient({ ipcRenderer: ipc, isReady: () => true });
    const config = createCoreConfigClient({ ipcRenderer: ipc, shouldReplaceWintun: () => false });
    const start = { onServiceFallback() {} };
    const pending = [lifecycle.start(start), other.start(start), config.updateGeoip("home", {}, () => {})];
    const stream = streams("traffic");
    await Promise.all(pending);
    ids.push(new RequestIds().next(), new RequestIds().next());
    assert.equal(new Set(ids).size, ids.length);
    lifecycle.dispose();
    other.dispose();
    streams.dispose();
    stream.terminate();
    assert.ok([...events.values()].every((listeners) => listeners.size === 0));
});
