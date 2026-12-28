"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { ProfileFileWatchers } = require("../../main/src/main/features/profiles/profile-file-watchers");
const { createHash } = require("node:crypto");
if (!globalThis.crypto) globalThis.crypto = require("node:crypto").webcrypto;

test("only the current watch, published file identity and unchanged bytes can identify an internal update", async () => {
    const sender = { isDestroyed: () => false },
        events = [];
    const original = { isFile: () => true, isSymbolicLink: () => false, ino: 1n, dev: 2n, mtimeNs: 3n, size: 3n };
    let actual = original,
        source = "one",
        change,
        next,
        pause;
    const owner = new ProfileFileWatchers({
        files: {
            watch(_folder, callback) {
                change = callback;
                return Object.assign(new EventEmitter(), {
                    close() {
                        this.emit("close");
                    }
                });
            },
            stat: async () => {
                if (!actual) throw Error("identity unavailable");
                return actual;
            }
        },
        snapshots: {
            load: async () => ({ files: [{ time: "one.yml" }, { time: "other.yml" }] }),
            read: async () => {
                if (pause) {
                    const hold = pause;
                    pause = undefined;
                    hold.started.resolve();
                    await hold.finished.promise;
                    throw Error("old file was replaced");
                }
                return source;
            }
        },
        notifications: {
            notify(_sender, filename, kind, ...details) {
                events.push([filename, kind, ...details]);
                next.resolve();
            }
        }
    });
    const publish = { stat: original, digest: createHash("sha256").update("one").digest("hex"), kind: "download" };
    async function verify(kind, filename = "one.yml", ...details) {
        next = deferred();
        change("rename", filename);
        await next.promise;
        assert.deepEqual(events.pop(), [filename, kind, ...details]);
    }
    assert.equal(owner.capture(sender), undefined);
    await owner.start(sender, "dir");
    const record = owner.capture(sender);
    record("other", "one.yml", publish);
    await verify(undefined);
    record("dir", "one.yml", publish);
    await verify("download");
    await verify("download");
    await verify(undefined, "other.yml");
    const hold = (pause = { started: deferred(), finished: deferred() });
    change("rename", "one.yml");
    await hold.started.promise;
    record("dir", "one.yml", { ...publish });
    await verify("download");
    hold.finished.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(events, [], "a stale failed read cannot override a subsequent identified write");
    source = "two";
    await verify(undefined);
    source = "one";
    await verify(undefined);
    const receipt = { committed: false };
    const editor = { ...publish, kind: 42, receipt };
    actual = { ...original, ino: 77n };
    record("dir", "one.yml", editor);
    await verify(undefined);
    receipt.committed = true;
    record("dir", "one.yml", editor);
    await verify("replaced-edit", "one.yml", 42);
    await verify(undefined);
    actual = undefined;
    record("dir", "one.yml", editor);
    await verify(undefined);
    actual = original;
    record("dir", "one.yml", editor);
    await verify(42);
    source = "different";
    await verify("replaced-edit", "one.yml", 42);
    source = "one";
    record("other", "one.yml", editor);
    await verify(undefined);
    for (const edit of [{ ino: 2n }, { mtimeNs: 9n }, { size: 4n }, { dev: 4n }, { isSymbolicLink: () => true }]) {
        record("dir", "one.yml", publish);
        actual = { ...original, ...edit };
        await verify(undefined);
        actual = original;
        await verify(undefined);
    }
    await owner.start(sender, "dir");
    record("dir", "one.yml", publish);
    await verify(undefined);
    actual = { ...original, ino: 77n };
    record("dir", "one.yml", editor);
    await verify(undefined);
    assert.equal(owner.capture({ isDestroyed: () => false }), undefined);
    await owner.dispose();
});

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
