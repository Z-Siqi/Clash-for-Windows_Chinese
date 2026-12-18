"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { ProfileFileWatchers } = require("../../main/src/main/features/profiles/profile-file-watchers");

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

test("stop waits for native closure and already-started reads, and retired snapshots cannot notify", async () => {
    const read = deferred();
    let changed,
        native,
        reads = 0;
    const notifications = [];
    const sender = { isDestroyed: () => false };
    const owner = new ProfileFileWatchers({
        files: {
            watch(_folder, callback) {
                changed = callback;
                native = Object.assign(new EventEmitter(), {
                    close() {
                        this.requested = true;
                    }
                });
                return native;
            }
        },
        snapshots: { load: () => (++reads === 1 ? Promise.resolve({ files: [{ time: "one.yml" }] }) : read.promise) },
        notifications: { notify: (_sender, filename) => notifications.push(filename) }
    });
    await owner.start(sender, "isolated");
    changed("rename", "one.yml");
    await new Promise((resolve) => setImmediate(resolve));
    let stopped = false;
    const stopping = owner.stop(sender).then(() => {
        stopped = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(native.requested, true);
    native.emit("close");
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(stopped, false, "native close alone does not retire in-flight read handles");
    read.resolve({ files: [{ time: "one.yml" }] });
    await stopping;
    assert.deepEqual(notifications, []);
    assert.equal(reads, 2);
});

test("a stop during asynchronous initialization is serialized after setup and leaves no late watcher", async () => {
    const initial = deferred();
    let opened = 0,
        closed = 0;
    const sender = { isDestroyed: () => false };
    const owner = new ProfileFileWatchers({
        files: {
            watch() {
                opened++;
                return Object.assign(new EventEmitter(), {
                    close() {
                        closed++;
                        this.emit("close");
                    }
                });
            }
        },
        snapshots: { load: () => initial.promise },
        notifications: {
            notify() {
                assert.fail("no live delivery");
            }
        }
    });
    const starting = owner.start(sender, "isolated");
    const stopping = owner.stop(sender);
    initial.resolve({ files: [] });
    await Promise.all([starting, stopping]);
    assert.equal(opened, 1);
    assert.equal(closed, 1);
    await owner.dispose();
    assert.equal(closed, 1);
});

test("final disposal retires a pending setup and rejects future subscriptions", async () => {
    const initial = deferred();
    let opened = 0;
    const sender = { isDestroyed: () => false };
    const owner = new ProfileFileWatchers({
        files: {
            watch() {
                opened++;
                throw Error("disposed setup must not open a watcher");
            }
        },
        snapshots: { load: () => initial.promise },
        notifications: { notify() {} }
    });
    const starting = owner.start(sender, "isolated");
    const stopping = owner.dispose();
    assert.equal(owner.dispose(), stopping);
    initial.resolve({ files: [] });
    await Promise.all([starting, stopping]);
    assert.equal(opened, 0);
    await assert.rejects(owner.start(sender, "isolated"), /disposed/);
});

test("a persistent native close failure remains observable rather than becoming a successful stop", async () => {
    const sender = { isDestroyed: () => false };
    const failure = Error("isolated native close failure");
    const native = Object.assign(new EventEmitter(), {
        close() {
            throw failure;
        }
    });
    const owner = new ProfileFileWatchers({
        files: { watch: () => native },
        snapshots: { load: async () => ({ files: [] }) },
        notifications: { notify() {} }
    });
    await owner.start(sender, "isolated");
    await assert.rejects(owner.stop(sender), (error) => error === failure);
    native.close = () => native.emit("close");
    await owner.dispose();
});
