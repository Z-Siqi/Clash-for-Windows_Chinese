"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { HomeProfileUpdateController } = require("../../main/src/renderer/features/home/profile-update-controller");

function pending() {
    let resolve;
    const promise = new Promise((answer) => {
        resolve = answer;
    });
    return { promise, resolve };
}

function fixture(overrides = {}) {
    const events = [];
    const state = {
        folder: "/temporary/profiles",
        suspended: false,
        unavailable: false,
        profiles: { index: 0, files: [{ time: "first.yml", url: "https://fixture.test/first", interval: 1 }] }
    };
    const failed = {};
    const dependencies = {
        state: {
            read: () => state,
            failedAt: (url) => failed[url],
            clearFailure: (url) => {
                delete failed[url];
            },
            succeeded: (url) => events.push(["success", url]),
            failed: (url, at) => {
                failed[url] = at;
            }
        },
        files: { times: async () => ({ "first.yml": 1 }), cleanup: async () => assert.fail("unexpected cleanup") },
        actions: {
            download: async (profile) => {
                events.push(["download", profile.url]);
                return { success: true };
            },
            refresh: async () => events.push(["refresh"])
        },
        schedule: { matchesCron: () => false, expired: (at, hours, now) => at + hours * 3600000 < now },
        now: () => 7200000,
        ...overrides
    };
    return { owner: new HomeProfileUpdateController(dependencies), state, dependencies, events, failed };
}

test("disposing or changing folders during timestamp IO cannot download or clean files", async () => {
    for (const change of [
        (fixture) => fixture.owner.dispose(),
        (fixture) => {
            fixture.state.folder = "/other";
        }
    ]) {
        const wait = pending();
        const item = fixture({
            files: { times: () => wait.promise, cleanup: async () => assert.fail("late cleanup") }
        });
        const operation = item.owner.update();
        change(item);
        wait.resolve({ "first.yml": 1 });
        await operation;
        assert.deepEqual(item.events, []);
    }
});

test("a completed download cannot publish or clean after owner disposal", async () => {
    const wait = pending();
    const item = fixture();
    item.dependencies.actions.download = () => wait.promise;
    const operation = item.owner.update();
    await new Promise(setImmediate);
    item.owner.dispose();
    wait.resolve({ success: true, message: "ignored" });
    await operation;
    assert.deepEqual(item.events, []);
    assert.deepEqual(item.failed, {});
});

test("a concurrent edit moving the updated card refreshes the latest selected identity", async () => {
    const wait = pending();
    const item = fixture();
    item.dependencies.actions.download = () => wait.promise;
    const operation = item.owner.update();
    await new Promise(setImmediate);
    item.state.profiles.files.unshift({ time: "new.yml", url: "https://fixture.test/new" });
    item.state.profiles.index = 1;
    wait.resolve({ success: true, targetIndex: 0 });
    await operation;
    assert.equal(item.events.filter((event) => event[0] === "refresh").length, 1);
    assert.equal(item.state.profiles.index, 1);
});

test("retry failures respect the interval", async () => {
    const item = fixture();
    item.state.unavailable = true;
    item.failed["first.yml"] = 7000000;
    await item.owner.update();
    assert.deepEqual(item.events, []);
    item.failed["first.yml"] = 1;
    item.dependencies.actions.download = async () => ({ message: "failed" });
    await item.owner.update();
    assert.equal(item.failed["first.yml"], 7200000);
    assert.deepEqual(item.events, []);
});

test("parallel ticks may start other due URLs without deleting files", async () => {
    const wait = pending();
    const item = fixture();
    item.state.profiles.files[0].cron = "* * * * *";
    item.dependencies.schedule.matchesCron = () => true;
    item.dependencies.actions.download = async (profile) => {
        item.events.push(["download", profile.url]);
        return profile.time === "first.yml" ? wait.promise : { success: true };
    };
    const first = item.owner.update();
    await new Promise(setImmediate);
    item.state.profiles.files.push({ time: "second.yml", url: "https://fixture.test/second", cron: "* * * * *" });
    await item.owner.update();
    assert.equal(item.events.filter((event) => event[0] === "download").length, 2);
    assert.equal(item.events.filter((event) => event[0] === "cleanup").length, 0);
    wait.resolve({ success: true });
    await first;
    assert.equal(item.events.filter((event) => event[0] === "cleanup").length, 0);
});

test("subscriptions sharing an address retain independent headers, retry state and selection", async () => {
    const item = fixture();
    const [first] = item.state.profiles.files;
    const second = { ...first, time: "second.yml", headers: "second" };
    item.state.profiles.files.push(second);
    item.state.profiles.index = 1;
    item.dependencies.files.times = async () => ({ "first.yml": 1, "second.yml": 1 });
    item.failed["first.yml"] = 7000000;
    const seen = [];
    item.dependencies.actions.download = async (profile) => {
        seen.push([profile.time, profile.headers]);
        return { success: true };
    };
    await item.owner.update();
    assert.deepEqual(seen, [["second.yml", "second"]]);
    assert.deepEqual(item.events, [["refresh"], ["success", "second.yml"]]);
    assert.equal(item.failed["first.yml"], 7000000);
});

test("local files and cron-only subscriptions do not trigger a timestamp scan", async () => {
    const item = fixture();
    item.dependencies.files.times = () => assert.fail("unnecessary directory scan");
    item.state.profiles.files = [
        { time: "local.yml" },
        { time: "cron.yml", url: "https://example.invalid", cron: "0 * * * *" }
    ];
    item.dependencies.schedule.matchesCron = () => true;
    await item.owner.update();
    assert.deepEqual(item.events, [
        ["download", "https://example.invalid"],
        ["success", "cron.yml"]
    ]);
});
