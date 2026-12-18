"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ProfilesRepositoryClient } = require("../../main/src/renderer/core/native/repository-client");
const { createOperationActivity } = require("../../main/src/shared/core/native/operation-activity");

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

test("watch close waits for initialization and stop acknowledgement, is idempotent and retires queued delivery", async () => {
    const setup = deferred(),
        stopped = deferred();
    const operations = [],
        delivered = [];
    let receive,
        removed = 0;
    const client = new ProfilesRepositoryClient({
        getHome: () => "isolated",
        ipcRenderer: {
            on(_channel, callback) {
                receive = callback;
            },
            removeListener() {
                removed++;
            },
            invoke(_channel, operation) {
                operations.push(operation);
                return operation === "watch" ? setup.promise : stopped.promise;
            }
        }
    });
    const watcher = client.watch("isolated/profiles", (name) => delivered.push(name));
    let finished = false;
    const closing = watcher.close();
    closing.then(() => {
        finished = true;
    });
    assert.equal(watcher.close(), closing);
    assert.equal(removed, 1);
    receive({}, "retired.yml");
    assert.deepEqual(delivered, []);
    assert.deepEqual(operations, ["watch"]);
    setup.resolve({ ok: true });
    await watcher.ready;
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(operations, ["watch", "stop-watch"]);
    assert.equal(finished, false);
    stopped.resolve({ ok: true });
    await closing;
    assert.equal(finished, true);
});

test("watch cleanup remains available after profile writes are frozen for a directory transition", async () => {
    const activity = createOperationActivity();
    const operations = [];
    const client = new ProfilesRepositoryClient({
        getHome: () => "isolated",
        activity,
        ipcRenderer: {
            on() {},
            removeListener() {},
            invoke: async (_channel, operation) => {
                operations.push(operation);
                return { ok: true };
            }
        }
    });
    const watcher = client.watch("isolated/profiles", () => {});
    await watcher.ready;
    const release = activity.freeze();
    try {
        await watcher.close();
    } finally {
        release();
    }
    assert.deepEqual(operations, ["watch", "stop-watch"]);
});

test("a failed subscription is observable and closing it does not create a late native request", async () => {
    const operations = [];
    const client = new ProfilesRepositoryClient({
        getHome: () => "isolated",
        ipcRenderer: {
            on() {},
            removeListener() {},
            invoke: async (_channel, operation) => {
                operations.push(operation);
                return { ok: false, error: "Isolated watcher unavailable" };
            }
        }
    });
    const watcher = client.watch("isolated/profiles", () => {});
    await assert.rejects(watcher.ready, /Isolated watcher unavailable/);
    await watcher.close();
    assert.deepEqual(operations, ["watch"]);
});
