"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createRepositoryClients } = require("../../main/src/renderer/core/native/repository-client");

test("a replacement profile watch waits for the previous asynchronous unsubscribe", async () => {
    const calls = [];
    const listeners = new Set();
    let finishStart;
    let finishStop;
    const ipcRenderer = {
        on(_channel, listener) {
            listeners.add(listener);
        },
        removeListener(_channel, listener) {
            listeners.delete(listener);
        },
        invoke(_channel, operation, request) {
            calls.push([operation, request.profilesPath]);
            if (calls.length === 1)
                return new Promise((resolve) => {
                    finishStart = () => resolve({ ok: true });
                });
            if (calls.length === 2)
                return new Promise((resolve) => {
                    finishStop = () => resolve({ ok: true });
                });
            return Promise.resolve({ ok: true });
        }
    };
    const { profiles } = createRepositoryClients({ ipcRenderer, getHome: () => "/fixture" });
    const first = profiles.watch("/first", () => {});
    const second = profiles.watch("/second", () => {});
    finishStart();
    await first.ready;
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, [
        ["watch", "/first"],
        ["stop-watch", "/first"]
    ]);
    finishStop();
    await second.ready;
    assert.deepEqual(calls[2], ["watch", "/second"]);
    await second.close();
    assert.equal(listeners.size, 0);
});
