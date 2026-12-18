"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
    ProfileDownloadController,
    MANUAL_STOP
} = require("../../main/src/renderer/features/profiles/profile-download-controller");

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

function fixture() {
    const cancelled = [],
        selected = [],
        alerts = [],
        timers = [],
        cleared = [];
    const transport = {
        download: async () => ({ success: true, targetIndex: 0 }),
        CancelToken: class {
            constructor(register) {
                this.promise = new Promise((resolve) =>
                    register((reason) => {
                        cancelled.push(reason);
                        resolve(reason);
                    })
                );
            }
        }
    };
    const owner = new ProfileDownloadController({
        transport,
        feedback: { now: () => 42, failedMessage: () => "Localized retry message" },
        clock: {
            schedule(callback, delay) {
                timers.push({ callback, delay });
                return timers.length;
            },
            cancel: (handle) => cleared.push(handle)
        }
    });
    const view = {
        profileCancellations: {},
        settings: {},
        profiles: [],
        pfs: { index: 0 },
        now: 0,
        btnType: 0,
        subUrl: "",
        $alert: (options) => alerts.push(options),
        updateConfig: (options) => owner.update(view, options),
        refreshProfile: (profile, options) => owner.refresh(view, profile, options),
        switchProfile: (index) => selected.push(index)
    };
    return { owner, transport, view, cancelled, selected, alerts, timers, cleared };
}

test("cancel then restart preserves the new cancellation handle and rejects an older successful completion", async () => {
    const h = fixture(),
        first = deferred(),
        second = deferred();
    let reads = 0;
    h.transport.download = () => (++reads === 1 ? first.promise : second.promise);
    const profile = { url: "https://example.invalid/profile" };
    const old = h.owner.refresh(h.view, profile);
    await h.owner.refresh(h.view, profile);
    const current = h.owner.refresh(h.view, profile);
    const handle = h.view.profileCancellations[profile.url];
    first.resolve({ success: true, targetIndex: 0 });
    assert.equal(await old, false);
    assert.equal(h.view.profileCancellations[profile.url], handle);
    assert.deepEqual(h.cancelled, [MANUAL_STOP]);
    assert.deepEqual(h.selected, []);
    assert.equal(h.view.now, 0);
    second.resolve({ success: true, targetIndex: 0 });
    assert.equal(await current, true);
    assert.deepEqual(h.selected, [0]);
    assert.deepEqual(h.view.profileCancellations, {});
});

test("route retirement cancels downloads, blocks late publication and allows a fresh cached reentry", async () => {
    const h = fixture(),
        pending = deferred();
    h.transport.download = () => pending.promise;
    const old = h.owner.refresh(h.view, { url: "https://example.invalid/profile" });
    h.owner.retire(h.view);
    h.owner.retire(h.view);
    assert.deepEqual(h.cancelled, [MANUAL_STOP]);
    assert.deepEqual(h.view.profileCancellations, {});
    pending.resolve({ success: true, targetIndex: 0 });
    assert.equal(await old, false);
    assert.equal(h.view.now, 0);
    assert.deepEqual(h.selected, []);
    h.owner.activate(h.view);
    h.transport.download = async () => ({ success: true, targetIndex: 0 });
    assert.equal(await h.owner.refresh(h.view, { url: "https://example.invalid/profile" }), true);
});

test("an older form reset cannot reopen the submit guard during the next download and teardown cancels it", async () => {
    const h = fixture(),
        second = deferred();
    h.view.subUrl = "https://example.invalid/first";
    await h.owner.submit(h.view);
    assert.equal(h.view.btnType, 2);
    assert.equal(h.timers[0].delay, 3000);
    h.view.subUrl = "https://example.invalid/second";
    h.transport.download = () => second.promise;
    const submitting = h.owner.submit(h.view);
    assert.equal(h.view.btnType, 3);
    assert.deepEqual(h.cleared, [1]);
    h.timers[0].callback();
    assert.equal(h.view.btnType, 3);
    second.resolve({ success: true, targetIndex: 0 });
    await submitting;
    assert.equal(h.view.btnType, 2);
    h.owner.retire(h.view);
    assert.deepEqual(h.cleared, [1, 2]);
    assert.equal(h.view.btnType, 0);
    h.timers[1].callback();
    assert.equal(h.view.btnType, 0);
});

test("a pending form completion cannot modify the next route lifetime or leave its button locked", async () => {
    const h = fixture(),
        old = deferred();
    h.view.subUrl = "https://example.invalid/first";
    h.transport.download = () => old.promise;
    const submitting = h.owner.submit(h.view);
    h.owner.retire(h.view);
    h.owner.activate(h.view);
    assert.equal(h.view.btnType, 0);
    old.resolve({ success: true, targetIndex: 0 });
    await submitting;
    assert.equal(h.view.subUrl, "https://example.invalid/first");
    assert.equal(h.view.btnType, 0);
    assert.deepEqual(h.timers, []);
});

test("download results never guess a selected index and malformed empty results use a localized failure", async () => {
    const h = fixture();
    for (const targetIndex of [undefined, -1, 0.5]) {
        h.transport.download = async () => ({ success: true, targetIndex });
        assert.equal(
            await h.owner.update(h.view, { url: "https://example.invalid/profile", selectAfterUpdated: true }),
            true
        );
    }
    assert.deepEqual(h.selected, []);
    h.transport.download = async () => undefined;
    assert.equal(await h.owner.update(h.view, { url: "https://example.invalid/profile" }), false);
    assert.equal(h.alerts[0].content, "Localized retry message");
});

test("default download form timers preserve browser receivers and are cancelled on retirement", async () => {
    const vm = require("node:vm");
    const fs = require("node:fs");
    const { browserTimerContext } = require("../fixtures/browser-timer-context");
    const context = browserTimerContext();
    vm.runInContext(
        fs.readFileSync(
            require.resolve("../../main/src/renderer/features/profiles/profile-download-controller"),
            "utf8"
        ),
        context
    );
    const h = fixture();
    const owner = new context.module.exports.ProfileDownloadController({
        transport: h.transport,
        feedback: { now: () => 42, failedMessage: () => "Retry" }
    });
    h.view.subUrl = "https://example.invalid/profile";
    h.view.updateConfig = (options) => owner.update(h.view, options);
    try {
        await owner.submit(h.view);
        assert.equal(h.view.btnType, 2);
    } finally {
        owner.retire(h.view);
    }
    assert.deepEqual(Array.from(context.timerCalls), ["setTimeout", "clearTimeout"]);
});

test("refresh-all can cancel one of two subscriptions with the same URL", async () => {
    const h = fixture(),
        pending = deferred(),
        calls = [];
    h.view.profiles = ["a", "b"].map((id) => ({ time: id + ".yml", url: "https://example.invalid/same", headers: id }));
    h.transport.download = ({ time, headersString }) => {
        calls.push([time, headersString]);
        return pending.promise;
    };
    const all = h.owner.all(h.view);
    assert.deepEqual(calls, [
        ["a.yml", "a"],
        ["b.yml", "b"]
    ]);
    await h.owner.refresh(h.view, h.view.profiles[0]);
    assert.deepEqual(Object.keys(h.view.profileCancellations), ["b.yml"]);
    pending.resolve({ success: true, targetIndex: 1 });
    assert.deepEqual(await all, [false, true]);
});

test("switch after download resolves the current card instead of a stale response index", async () => {
    const h = fixture(),
        url = "https://example.invalid/updated";
    h.view.profiles = [
        { time: "selected.yml", url },
        { time: "other.yml", url }
    ];
    h.transport.download = async () => ({ success: true, targetIndex: 1, targetTime: "selected.yml" });
    await h.owner.update(h.view, { url, time: "selected.yml", selectAfterUpdated: true });
    assert.deepEqual(h.selected, [0]);
});
