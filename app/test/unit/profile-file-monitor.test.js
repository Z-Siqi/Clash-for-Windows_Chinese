"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ProfileFileMonitor } = require("../../main/src/renderer/features/profiles/profile-file-monitor");

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

function fixture(overrides = {}, schedulerOverrides = {}, debounce) {
    let directory = "one";
    const published = [],
        watches = [],
        intervals = [],
        stopped = [],
        reapplied = [];
    const repository = {
        modificationTimes: async (folder) => ({ [folder]: 1 }),
        watch(folder, changed) {
            const watch = {
                folder,
                changed,
                closed: 0,
                close() {
                    this.closed++;
                }
            };
            watches.push(watch);
            return watch;
        },
        ...overrides
    };
    const owner = new ProfileFileMonitor({
        repository,
        view: {
            directory: () => directory,
            publishTimes: (times) => published.push(times),
            tick() {},
            reapplySelected: async (filename) => {
                if (filename === "selected.yml") reapplied.push(filename);
            }
        },
        timing: {
            debounce:
                debounce ??
                function (changed) {
                    changed.cancel = () => {};
                    return changed;
                },
            scheduler: {
                add(callback, delay) {
                    intervals.push({ callback, delay });
                    return String(intervals.length);
                },
                stop: (id) => stopped.push(id),
                ...schedulerOverrides
            }
        }
    });
    return {
        owner,
        published,
        watches,
        intervals,
        stopped,
        reapplied,
        repository,
        directory: (value) => {
            directory = value;
        }
    };
}

test("one route owns one watcher and interval, and only changed selected files request reapplication", async () => {
    const h = fixture();
    await h.owner.activate();
    await h.owner.activate();
    assert.equal(h.intervals.length, 1);
    assert.equal(h.intervals[0].delay, 60000);
    assert.equal(h.watches.length, 1);
    await h.watches[0].changed("other.yml");
    await h.watches[0].changed("selected.yml");
    assert.deepEqual(h.reapplied, ["selected.yml"]);
    h.owner.dispose();
    h.owner.dispose();
    assert.deepEqual(h.stopped, ["1"]);
    assert.equal(h.watches[0].closed, 1);
    await h.watches[0].changed("selected.yml");
    await h.intervals[0].callback();
    assert.deepEqual(h.reapplied, ["selected.yml"]);
});

test("an internal write updates display times and a later edit of that file is not ignored", async () => {
    const h = fixture();
    await h.owner.activate();
    const watch = h.watches[0];
    const before = h.published.length;
    await watch.changed("selected.yml", () => false);
    assert.equal(h.published.length, before + 1);
    assert.deepEqual(h.reapplied, []);
    await watch.changed("selected.yml");
    assert.deepEqual(h.reapplied, ["selected.yml"]);
    h.owner.dispose();
});

test("an internal write cannot consume another file's external edit in the same debounce window", async () => {
    for (const reverse of [false, true]) {
        let flush;
        const h = fixture({}, {}, (callback, delay) => {
            assert.equal(delay, 50);
            return () => {
                flush = callback;
            };
        });
        await h.owner.activate();
        const before = h.published.length;
        const pending = [["selected.yml"], ["other.yml", () => false]];
        for (const args of reverse ? pending.reverse() : pending) h.watches[0].changed(...args);
        assert.deepEqual(h.reapplied, []);
        await flush();
        assert.equal(h.published.length, before + 1);
        assert.deepEqual(h.reapplied, ["selected.yml"]);
        h.owner.dispose();
    }
});

test("changing directories rejects old metadata and watch events, including same-path route replacement", async () => {
    const old = deferred();
    const h = fixture({
        modificationTimes: (folder) => (folder === "one" ? old.promise : Promise.resolve({ current: 2 }))
    });
    const initial = h.owner.activate();
    h.directory("two");
    await h.owner.synchronize();
    assert.equal(h.watches[0].closed, 1);
    old.resolve({ obsolete: 1 });
    await initial;
    await h.watches[0].changed("selected.yml");
    assert.deepEqual(h.published.at(-1), { current: 2 });
    assert.deepEqual(h.reapplied, []);
    const count = h.published.length;
    h.owner.dispose();
    h.directory("two");
    await h.watches[1].changed("selected.yml");
    assert.equal(h.published.length, count);
});

test("only the latest metadata response publishes and disposal retires a pending selected-file event", async () => {
    const h = fixture();
    await h.owner.activate();
    const first = deferred(),
        second = deferred();
    let reads = 0;
    h.repository.modificationTimes = () => (++reads === 1 ? first.promise : second.promise);
    const old = h.owner.refresh(),
        latest = h.owner.refresh();
    second.resolve({ newest: 2 });
    assert.equal(await latest, true);
    first.resolve({ older: 1 });
    assert.equal(await old, false);
    assert.deepEqual(h.published.at(-1), { newest: 2 });
    const pending = deferred();
    h.repository.modificationTimes = () => pending.promise;
    const changed = h.watches[0].changed("selected.yml");
    h.owner.dispose();
    pending.resolve({ retired: 3 });
    await changed;
    assert.deepEqual(h.published.at(-1), { newest: 2 });
    assert.deepEqual(h.reapplied, []);
});

test("failed watcher initialization can retry the same directory, and an unavailable directory retires its watcher", async () => {
    const h = fixture();
    const watch = h.repository.watch;
    let attempt = 0;
    h.repository.watch = (...args) => {
        if (++attempt === 1) throw Error("isolated watcher unavailable");
        return watch(...args);
    };
    assert.equal(await h.owner.activate(), false);
    assert.equal(await h.owner.synchronize(), true);
    assert.equal(h.watches.length, 1);
    h.directory("");
    await h.owner.synchronize();
    assert.equal(h.watches[0].closed, 1);
    h.owner.dispose();
});

test("teardown failures cannot leave callbacks live or skip the remaining owned cleanup", async () => {
    let changed,
        tick,
        closeCalls = 0;
    const owner = new ProfileFileMonitor({
        repository: {
            modificationTimes: async () => ({}),
            watch(_folder, callback) {
                changed = callback;
                return {
                    close() {
                        closeCalls++;
                        throw Error("closing");
                    }
                };
            }
        },
        view: {
            directory: () => "one",
            publishTimes() {},
            tick() {},
            reapplySelected() {
                assert.fail("retired callback");
            }
        },
        timing: {
            debounce(callback) {
                callback.cancel = () => {
                    throw Error("closing");
                };
                return callback;
            },
            scheduler: {
                add(callback) {
                    tick = callback;
                    return "1";
                },
                stop() {
                    throw Error("closing");
                }
            }
        }
    });
    await owner.activate();
    assert.doesNotThrow(() => owner.dispose());
    assert.equal(closeCalls, 1);
    await changed("selected.yml");
    assert.equal(await tick(), false);
});

test("a delayed startup directory still initializes metadata when its optional periodic clock is unavailable", async () => {
    const h = fixture(
        {},
        {
            add() {
                throw Error("clock unavailable");
            }
        }
    );
    h.directory("");
    await h.owner.activate();
    h.directory("one");
    assert.equal(await h.owner.synchronize(), true);
    assert.deepEqual(h.published.at(-1), { one: 1 });
    assert.equal(h.watches.length, 1);
    h.owner.dispose();
    assert.equal(h.watches[0].closed, 1);
});
