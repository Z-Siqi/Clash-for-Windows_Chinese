"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createRepositoryClients } = require("../../main/src/renderer/core/native/repository-client");

test("an already queued matching editor event owns its refresh until an external event replaces it", async () => {
    let listener, marker;
    const changes = [];
    const { profiles } = createRepositoryClients({
        getHome: () => "/home",
        ipcRenderer: {
            on(_channel, callback) {
                listener = callback;
            },
            removeListener() {},
            async invoke(_channel, operation, request) {
                if (operation === "write-profile") {
                    marker = request.editId;
                    listener({}, request.time, marker);
                }
                return { ok: true };
            }
        }
    });
    const watch = profiles.watch("dir", (filename, apply) => changes.push([filename, apply]));
    await watch.ready;
    await profiles.writeProfile("dir", "one.yml", "first", "editor");
    assert.equal(profiles.claimEdit("dir", "one.yml"), false);
    assert.equal(changes[0][1](), true);
    assert.equal(changes[0][1](), false);
    await profiles.writeProfile("dir", "one.yml", "second", "editor");
    assert.equal(profiles.claimEdit("dir", "one.yml"), false);
    listener({}, "one.yml");
    assert.equal(changes[1][1](), false);
    assert.deepEqual(changes[2], ["one.yml", undefined]);
    await watch.close();
});

test("an earlier completion cannot take a newer write that has not yet returned", async () => {
    let listener, marker, release;
    const changes = [];
    const { profiles } = createRepositoryClients({
        getHome: () => "/home",
        ipcRenderer: {
            on(_channel, callback) {
                listener = callback;
            },
            removeListener() {},
            async invoke(_channel, operation, request) {
                if (operation === "write-profile") {
                    if (marker)
                        await new Promise((resolve) => {
                            release = resolve;
                        });
                    marker = request.editId;
                }
                return { ok: true };
            }
        }
    });
    const watch = profiles.watch("dir", (name, apply) => changes.push([name, apply?.() !== false]));
    await watch.ready;
    await profiles.writeProfile("dir", "one.yml", "first", "editor");
    const second = profiles.writeProfile("dir", "one.yml", "second", "editor");
    assert.equal(profiles.claimEdit("dir", "one.yml"), false);
    listener({}, "one.yml");
    release();
    await second;
    listener({}, "one.yml", marker);
    assert.equal(profiles.claimEdit("dir", "one.yml"), false);
    assert.deepEqual(changes, [
        ["one.yml", true],
        ["one.yml", true]
    ]);
    await watch.close();
});

test("only a confirmed replacement of this exact edit can cover its fallback completion", async () => {
    for (const timing of ["before-reply", "after-reply", "pending", "overlap", "other", "later", "plain", "old"]) {
        let listener, release, marker;
        const changes = [];
        const { profiles } = createRepositoryClients({
            getHome: () => "/home",
            ipcRenderer: {
                on(_channel, callback) {
                    listener = callback;
                },
                removeListener() {},
                async invoke(_channel, operation, request) {
                    if (operation === "write-profile") {
                        marker = request.editId;
                        await new Promise((resolve) => {
                            release = resolve;
                        });
                    }
                    return { ok: true };
                }
            }
        });
        const watch = profiles.watch("dir", (name, apply) => changes.push([name, () => apply?.() !== false]));
        await watch.ready;
        const saving = profiles.writeProfile("dir", "one.yml", "first", "editor");
        if (timing === "plain") listener({}, "one.yml");
        else
            listener(
                {},
                timing === "other" ? "other.yml" : "one.yml",
                "replaced-edit",
                timing === "old" ? marker - 1 : marker
            );
        if (!["pending", "overlap", "after-reply"].includes(timing)) assert.equal(changes[0][1](), true);
        release();
        await saving;
        if (timing === "after-reply") assert.equal(changes[0][1](), true);
        assert.equal(profiles.claimEdit("dir", "one.yml"), false);
        if (timing === "overlap") {
            assert.equal(changes[0][1](), true);
            assert.equal(changes[1][1](), false);
        } else if (["other", "pending", "plain", "old"].includes(timing)) {
            assert.equal(changes[1][0], "one.yml");
            assert.equal(changes[1][1](), true);
        } else assert.equal(changes.length, 1);
        assert.equal(profiles.claimEdit("dir", "one.yml", "leave"), false);
        if (timing === "later") {
            listener({}, "one.yml");
            assert.equal(changes.length, 2);
            assert.equal(changes[1][1](), true);
        }
        await watch.close();
    }
});

test("only a matching editor save can consume a watch event, with ordinary and old callers unaffected", async () => {
    let listener, marker;
    const changes = [];
    const { profiles } = createRepositoryClients({
        getHome: () => "/home",
        ipcRenderer: {
            on(_channel, callback) {
                listener = callback;
            },
            removeListener() {
                listener = undefined;
            },
            async invoke(_channel, operation, request) {
                if (operation === "write-profile") marker = request.editId;
                return { ok: true };
            }
        }
    });
    await profiles.writeProfile("dir", "one.yml", "{}", "editor");
    assert.equal(marker, undefined);
    const start = () => profiles.watch("dir", (name, apply) => changes.push([name, apply?.() !== false]));
    const first = start();
    await first.ready;
    await profiles.writeProfile("dir", "one.yml", "{}", "editor");
    assert.ok(Number.isSafeInteger(marker));
    assert.equal(profiles.claimEdit("other", "one.yml"), true);
    assert.equal(profiles.claimEdit("dir", "one.yml"), false);
    assert.deepEqual(changes, [["one.yml", true]]);
    listener({}, "one.yml", marker);
    listener({}, "other.yml", marker);
    listener({}, "one.yml", marker + 1);
    listener({}, "one.yml");
    const previous = marker;
    const retired = listener;
    await first.close();
    const second = start();
    await second.ready;
    retired({}, "one.yml", "replaced-edit", previous);
    listener({}, "one.yml", previous);
    await profiles.writeProfile("dir", "one.yml", "{}");
    assert.equal(marker, undefined);
    assert.deepEqual(changes, [
        ["one.yml", true],
        ["one.yml", false],
        ["other.yml", true],
        ["one.yml", true],
        ["one.yml", true],
        ["one.yml", true]
    ]);
    await second.close();
    assert.equal(listener, undefined);
});

test("only draining the replacement burst covers its editor completion or route leave", async () => {
    for (const leave of [false, true]) {
        let receive, release, marker, pending;
        const { profiles } = createRepositoryClients({
            getHome: () => "/home",
            ipcRenderer: {
                on(_channel, listener) {
                    receive = listener;
                },
                removeListener() {},
                async invoke(_channel, operation, request) {
                    if (operation === "write-profile") {
                        marker = request.editId;
                        await new Promise((resolve) => {
                            release = resolve;
                        });
                    }
                    return { ok: true };
                }
            }
        });
        const watch = profiles.watch("dir", (_name, apply) => {
            pending = () => apply?.() !== false;
        });
        await watch.ready;
        const saving = profiles.writeProfile("dir", "one.yml", "first", "editor");
        receive({}, "one.yml", "replaced-edit", marker);
        for (let i = 0; i < 3; i++) receive({}, "one.yml");
        if (!leave) {
            assert.equal(pending(), true);
            pending = undefined;
        }
        release();
        await saving;
        assert.equal(profiles.claimEdit("dir", "one.yml"), false);
        assert.equal(profiles.claimEdit("dir", "one.yml", "leave"), leave);
        if (!leave) {
            assert.equal(pending, undefined);
            receive({}, "one.yml");
            assert.equal(pending(), true);
        }
        await watch.close();
    }
});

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
            if (operation === "watch") for (const receive of listeners) receive({}, "early.yml");
            return Promise.resolve({ ok: true });
        }
    };
    const { profiles } = createRepositoryClients({ ipcRenderer, getHome: () => "/fixture" });
    const first = profiles.watch("/first", () => {});
    const changes = [];
    const second = profiles.watch("/second", (name) => changes.push(name));
    finishStart();
    await first.ready;
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, [
        ["watch", "/first"],
        ["stop-watch", "/first"]
    ]);
    // A queued notification only contains a filename, not its originating directory.
    for (const receive of listeners) receive({}, "late.yml");
    assert.deepEqual(changes, []);
    finishStop();
    await second.ready;
    assert.deepEqual(calls[2], ["watch", "/second"]);
    for (const receive of listeners) receive({}, "current.yml");
    assert.deepEqual(changes, ["early.yml", "current.yml"]);
    await second.close();
    assert.equal(listeners.size, 0);
});

test("a failed watch and its already retired replacement leave no event listener", async () => {
    const listeners = new Set();
    let calls = 0;
    const { profiles } = createRepositoryClients({
        getHome: () => "/fixture",
        ipcRenderer: {
            on(_channel, receive) {
                listeners.add(receive);
            },
            removeListener(_channel, receive) {
                listeners.delete(receive);
            },
            async invoke() {
                calls++;
                throw Error("unavailable");
            }
        }
    });
    const first = profiles.watch("/same", () => {});
    assert.equal(listeners.size, 1);
    await assert.rejects(first.ready);
    assert.equal(listeners.size, 0);
    const next = profiles.watch("/same", () => {});
    await next.close();
    assert.equal(calls, 1);
    assert.equal(listeners.size, 0);
});
