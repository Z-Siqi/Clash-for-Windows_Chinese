"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { ProfileDownloadJobs } = require("../../main/src/main/features/profiles/profile-download-jobs");

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

function snapshot() {
    return {
        payload: { type: "download", app: { profiles: { files: [], index: -1 } } },
        workerTimeout: 120000,
        notifications: false,
        timeoutResult: { result: { success: false, message: "Configured timeout" }, mutations: [] }
    };
}

function fixture({ complete = true } = {}) {
    const workers = [],
        timers = [],
        cleaned = [],
        listeners = new Set();
    const owner = new ProfileDownloadJobs({
        worker: {
            start() {
                const worker = Object.assign(new EventEmitter(), {
                    killed: 0,
                    postMessage(payload) {
                        this.payload = payload;
                        if (complete)
                            queueMicrotask(() =>
                                this.emit("message", {
                                    type: "result",
                                    ok: true,
                                    value: { result: { success: true }, mutations: [] }
                                })
                            );
                    },
                    kill() {
                        this.killed++;
                        this.emit("exit");
                    }
                });
                workers.push(worker);
                return worker;
            }
        },
        clock: {
            schedule(callback, delay) {
                const timer = { callback, delay };
                timers.push(timer);
                return timer;
            },
            cancel: (timer) => cleaned.push(timer)
        },
        lifetime: {
            subscribe(_sender, retire) {
                listeners.add(retire);
                return () => listeners.delete(retire);
            }
        },
        notifications: {
            display() {
                assert.fail("notifications disabled");
            }
        }
    });
    return { owner, workers, timers, cleaned, listeners };
}

test("four IDs are reserved before snapshot awaits and cancelled preparation retains its slot until quiescent", async () => {
    const h = fixture(),
        sender = {},
        gates = Array.from({ length: 4 }, deferred);
    const pending = gates.map((gate, index) =>
        h.owner.start(
            sender,
            index + 1,
            () => gate.promise,
            () => true
        )
    );
    const results = Promise.allSettled(pending);
    assert.throws(
        () =>
            h.owner.start(
                sender,
                1,
                async () => snapshot(),
                () => true
            ),
        /job/
    );
    assert.throws(
        () =>
            h.owner.start(
                sender,
                5,
                async () => snapshot(),
                () => true
            ),
        /job/
    );
    h.owner.cancel(sender, 1);
    assert.throws(
        () =>
            h.owner.start(
                sender,
                5,
                async () => snapshot(),
                () => true
            ),
        /job/
    );
    for (const gate of gates) gate.resolve(snapshot());
    const finished = await results;
    assert.equal(finished[0].status, "rejected");
    assert.equal(finished.filter((result) => result.status === "fulfilled").length, 3);
    assert.equal(h.workers.length, 3);
    assert.ok(h.workers.every((worker) => worker.killed === 1));
    assert.equal(h.listeners.size, 0);
    assert.equal(
        (
            await h.owner.start(
                sender,
                5,
                async () => snapshot(),
                () => true
            )
        ).result.success,
        true
    );
});

test("frame invalidation or renderer teardown during preparation never launches its worker", async () => {
    for (const reason of ["frame", "teardown"]) {
        const h = fixture(),
            gate = deferred(),
            sender = {};
        let authorized = true;
        const pending = h.owner.start(
            sender,
            1,
            () => gate.promise,
            () => authorized
        );
        const rejected = assert.rejects(pending, { code: "CFW_PROFILE_DOWNLOAD_FAILED" });
        if (reason === "frame") authorized = false;
        else for (const retire of h.listeners) retire();
        gate.resolve(snapshot());
        await rejected;
        assert.equal(h.workers.length, 0);
        assert.equal(h.listeners.size, 0);
    }
});

test("only the authorized sender can cancel and worker completion or timeout cleans each job once", async () => {
    const h = fixture({ complete: false }),
        sender = {};
    const pending = h.owner.start(
        sender,
        1,
        async () => snapshot(),
        () => true
    );
    await new Promise((resolve) => setImmediate(resolve));
    h.owner.cancel({}, 1);
    assert.equal(h.workers[0].killed, 0);
    h.timers[0].callback();
    assert.deepEqual(await pending, snapshot().timeoutResult);
    h.workers[0].emit("message", { type: "result", ok: true, value: { unexpected: true } });
    assert.equal(h.workers[0].killed, 1);
    assert.equal(h.cleaned.length, 1);
    assert.equal(h.listeners.size, 0);
});

test("disposal waits for preparation readers, rejects new reservations and sanitizes rejected preparation details", async () => {
    const h = fixture(),
        gate = deferred(),
        sender = {};
    const pending = h.owner.start(
        sender,
        1,
        () => gate.promise,
        () => true
    );
    const rejection = assert.rejects(pending, (error) => {
        assert.equal(error.message, "Profile download worker failed");
        return error.code === "CFW_PROFILE_DOWNLOAD_FAILED";
    });
    let disposed = false;
    const disposing = h.owner.dispose().then(() => {
        disposed = true;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(disposed, false);
    assert.throws(
        () =>
            h.owner.start(
                sender,
                2,
                async () => snapshot(),
                () => true
            ),
        /job/
    );
    gate.resolve(snapshot());
    await Promise.all([rejection, disposing]);
    assert.equal(h.workers.length, 0);
});

test("preparation errors preserve public repository codes without exposing their private native diagnostic", async () => {
    const h = fixture();
    const failure = Object.assign(Error("sensitive native diagnostic"), { code: "CFW_PROFILES_READ_PERMISSION" });
    await assert.rejects(
        h.owner.start(
            {},
            1,
            async () => {
                throw failure;
            },
            () => true
        ),
        (error) => {
            assert.equal(error.message, "Profile download worker failed");
            assert.equal(String(error.stack).includes("sensitive native diagnostic"), false);
            return error.code === "CFW_PROFILES_READ_PERMISSION";
        }
    );
    assert.equal(h.workers.length, 0);
    assert.equal(h.listeners.size, 0);
});
