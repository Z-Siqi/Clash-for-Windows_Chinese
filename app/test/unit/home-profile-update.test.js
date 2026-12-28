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
        activation: { phase: "applied", directory: "/temporary/profiles", runningTime: "first.yml" },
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
            incomplete: (unknown) => events.push(["incomplete", unknown]),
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
            refresh: async () => {
                events.push(["refresh"]);
                return { success: true };
            }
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

test("an account edit invalidates a settled update while another download or the reload is pending", async () => {
    for (const phase of ["download", "reload"]) {
        const wait = pending(),
            started = pending(),
            item = fixture();
        const file = item.state.profiles.files[0];
        file.headers = "X-Fixture: first";
        item.state.profiles.files.push({ time: "second.yml", url: "https://fixture.test/second", cron: "scheduled" });
        item.dependencies.schedule.matchesCron = () => true;
        item.dependencies.actions.download = (profile) => {
            if (phase === "download" && profile.time === "second.yml") {
                started.resolve();
                return wait.promise;
            }
            return { success: true };
        };
        item.dependencies.actions.refresh = () => {
            started.resolve();
            return wait.promise;
        };
        const update = item.owner.update();
        await started.promise;
        file.headers = "X-Fixture: second";
        wait.resolve({ success: phase === "download" });
        await update;
        assert.deepEqual(item.events, [["success", "second.yml"]]);
        assert.deepEqual(item.failed, {});
    }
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
    item.state.activation.runningTime = second.time;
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

test("an unavailable apply cannot hide already finished failures and successes later in a scheduled batch", async () => {
    for (const fault of ["reject", "throw", "superseded", "sync-download"]) {
        const h = fixture(),
            files = h.state.profiles.files;
        files.push(...["second.yml", "last.yml"].map((time) => ({ ...files[0], time })));
        h.dependencies.files.times = async () => ({ "first.yml": 1, "second.yml": 1, "last.yml": 1 });
        const refreshed = [];
        h.dependencies.actions.refresh = async (candidate) => {
            refreshed.push(candidate);
            if (fault === "throw") throw Error("private");
            return { success: false, superseded: fault === "superseded" };
        };
        h.dependencies.actions.download = ({ time }) => {
            if (time !== "second.yml") return Promise.resolve({ success: true, targetTime: time });
            if (fault === "sync-download") throw Error("private");
            return Promise.resolve({ success: false, code: "CFW_PROFILE_HTTP", httpStatus: 404 });
        };
        await h.owner.update();
        assert.deepEqual(refreshed, [
            { time: "first.yml", url: files[0].url, directory: h.state.folder, refreshOnly: true }
        ]);
        assert.deepEqual(h.events, [
            ...(fault === "superseded" ? [] : [["incomplete", fault === "throw"]]),
            ["success", "first.yml"],
            ["success", "last.yml"]
        ]);
        assert.deepEqual(h.failed, { "second.yml": 7200000 });
        assert.equal(h.owner.updating.size, 0);
        h.events.length = 0;
        h.dependencies.files.times = async () => ({ "first.yml": 7200000, "second.yml": 1, "last.yml": 7200000 });
        await h.owner.update();
        assert.deepEqual(h.events, []);
    }
});

test("scheduled refreshes cannot use a startup index, a mutable URL, or an obsolete core as active identity", async () => {
    for (const fault of [
        "unknown",
        "core",
        "url",
        "replacement",
        "pending",
        "pending-refresh",
        "pending-unconfirmed",
        "unsaved"
    ]) {
        const h = fixture(),
            files = h.state.profiles.files;
        files.push({ ...files[0], time: "second.yml" });
        h.dependencies.files.times = async () => ({ "first.yml": 1, "second.yml": 1 });
        const refreshed = [];
        h.dependencies.actions.refresh = async (candidate) => {
            refreshed.push(candidate);
            return { success: true };
        };
        if (fault === "unknown") h.state.activation = { phase: "unknown", directory: h.state.folder };
        if (fault === "unsaved")
            h.state.activation = { phase: "unsaved", directory: h.state.folder, runningTime: "second.yml" };
        if (fault.startsWith("pending"))
            h.state.activation = {
                ...h.state.activation,
                phase: "applying",
                pendingTime: "second.yml",
                pendingRefresh:
                    fault === "pending-refresh"
                        ? "running"
                        : fault === "pending-unconfirmed"
                          ? "unconfirmed"
                          : undefined
            };
        h.dependencies.actions.download = async ({ time }) => {
            if (fault === "url") files[0].url = "https://replaced.invalid";
            if (fault === "core") h.state.coreRevision = 2;
            return { success: true, targetTime: fault === "replacement" ? "other.yml" : time };
        };
        await h.owner.update();
        const reload = fault === "unsaved" || fault.startsWith("pending");
        assert.deepEqual(
            refreshed,
            reload
                ? [
                      {
                          time: "second.yml",
                          url: files[1].url,
                          directory: h.state.folder,
                          ...(fault === "pending" ? {} : { refreshOnly: true })
                      }
                  ]
                : []
        );
        if (fault === "url") assert.deepEqual(h.events, [["success", "second.yml"]]);
        assert.equal(h.owner.updating.size, 0);
    }
});

test("changing folder or suspending during the first application retires the rest of the scheduled batch", async () => {
    for (const change of ["folder", "suspend", "dispose", "replace"]) {
        const h = fixture(),
            files = h.state.profiles.files;
        files.push({ ...files[0], time: "second.yml" });
        h.dependencies.files.times = async () => ({ "first.yml": 1, "second.yml": 1 });
        h.dependencies.actions.download = async () => ({ success: true });
        h.dependencies.actions.refresh = async () => {
            if (change === "folder") h.state.folder = "other";
            if (change === "suspend") h.state.suspended = true;
            if (change === "dispose") h.owner.dispose();
            if (change === "replace") files[0].url = "https://other.invalid";
            throw Error("private");
        };
        await h.owner.update();
        assert.deepEqual(h.events, change === "replace" ? [["success", "second.yml"]] : []);
        assert.equal(h.owner.updating.size, 0);
    }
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
