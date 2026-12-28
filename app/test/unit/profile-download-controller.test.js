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
        download: async ({ url }) => ({ success: true, targetIndex: 0, targetTime: new URL(url).pathname.slice(1) }),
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
        profiles: ["profile", "first", "second"].map((time) => ({ time, url: "https://example.invalid/" + time })),
        profilesPath: "profiles",
        homeState: {
            coreRunRevision: 1,
            profileApplyRevision: 2,
            profileActivation: { phase: "applied", directory: "profiles", coreRevision: 1, runningTime: "profile" }
        },
        pfs: { index: 0 },
        now: 0,
        btnType: 0,
        subUrl: "",
        $alert: (options) => alerts.push(options),
        updateConfig: (options) => owner.update(view, options),
        updateSubscription: (profile, options) => owner.updateSubscription(view, profile, options),
        switchProfile: (index) => {
            selected.push(index);
            return true;
        }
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
    const old = h.owner.updateSubscription(h.view, profile);
    await h.owner.updateSubscription(h.view, profile);
    const current = h.owner.updateSubscription(h.view, profile);
    const handle = h.view.profileCancellations[profile.url];
    first.resolve({ success: true, targetIndex: 0 });
    assert.equal(await old, false);
    assert.equal(h.view.profileCancellations[profile.url], handle);
    assert.deepEqual(h.cancelled, [MANUAL_STOP]);
    assert.deepEqual(h.selected, []);
    assert.equal(h.view.now, 0);
    second.resolve({ success: true, targetIndex: 0, targetTime: "profile" });
    assert.equal(await current, true);
    assert.deepEqual(h.selected, [0]);
    assert.deepEqual(h.view.profileCancellations, {});
});

test("route retirement cancels downloads, blocks late publication and allows a fresh cached reentry", async () => {
    const h = fixture(),
        pending = deferred();
    h.transport.download = () => pending.promise;
    const old = h.owner.updateSubscription(h.view, { url: "https://example.invalid/profile" });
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
    assert.equal(await h.owner.updateSubscription(h.view, { url: "https://example.invalid/profile" }), true);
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
    second.resolve({ success: true, targetIndex: 0, targetTime: "second" });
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

test("a completed transfer alone cannot claim successful selection or use a returned position", async () => {
    const h = fixture();
    for (const targetIndex of [undefined, -1, 0.5, 0]) {
        h.transport.download = async () => ({ success: true, targetIndex });
        assert.equal(
            await h.owner.update(h.view, { url: "https://example.invalid/profile", selectAfterUpdated: true }),
            false
        );
        assert.equal(h.view.downloadNotice, "deferred");
    }
    assert.deepEqual(h.selected, []);
    h.transport.download = async () => undefined;
    assert.equal(await h.owner.update(h.view, { url: "https://example.invalid/profile" }), false);
    assert.equal(h.alerts[0].content, "Localized retry message");
});

test("the form discards the downloaded URL but distinguishes a rejected or thrown apply from success", async () => {
    for (const outcome of ["reject", "throw", "success"]) {
        const h = fixture();
        h.view.subUrl = "https://example.invalid/profile";
        h.view.switchProfile = async () => {
            if (outcome === "throw") throw Error("private exception");
            return outcome === "success";
        };
        await h.owner.submit(h.view);
        assert.equal(h.view.subUrl, "");
        assert.equal(h.view.btnType, outcome === "success" ? 2 : 0);
        assert.equal(h.view.downloadNotice, outcome === "success" ? "" : "incomplete");
        assert.deepEqual(h.alerts, []);
    }
});

test("a transferred profile never leaves a false error on the next URL or clears an independent transfer error", async () => {
    const h = fixture(),
        entering = deferred(),
        reply = deferred();
    h.view.subUrl = "https://example.invalid/profile";
    h.view.switchProfile = async () => {
        entering.resolve();
        return reply.promise;
    };
    const downloading = h.owner.submit(h.view);
    await entering.promise;
    h.view.subUrl = "https://example.invalid/second";
    reply.resolve(false);
    await downloading;
    assert.equal(h.view.btnType, 0);
    assert.equal(h.view.subUrl, "https://example.invalid/second");
    assert.deepEqual(h.timers, []);
    h.transport.download = async () => ({ success: false });
    await h.owner.submit(h.view);
    assert.equal(h.view.btnType, 1);
    assert.equal(h.view.subUrl, "https://example.invalid/second");
    assert.equal(h.timers.length, 1);
    h.timers[0].callback();
    assert.equal(h.view.btnType, 0);
});

test("a cancelled or retired form request is neutral without clearing new input or hiding the next failure", async () => {
    for (const replace of [false, true]) {
        const h = fixture(),
            reply = deferred();
        h.view.subUrl = h.view.profiles[0].url;
        h.transport.download = () => reply.promise;
        const request = h.owner.submit(h.view);
        if (replace) h.view.subUrl = h.view.profiles[1].url;
        reply.resolve({ success: false, cancelled: true, code: "CFW_PROFILE_TARGET_CHANGED", message: "ignore" });
        await request;
        assert.equal(h.view.btnType, 0);
        assert.equal(h.view.subUrl, h.view.profiles[replace ? 1 : 0].url);
        assert.deepEqual(h.timers, []);
        assert.deepEqual(h.alerts, []);
        assert.deepEqual(h.selected, []);
        h.transport.download = async () => ({ success: false });
        await h.owner.submit(h.view);
        assert.equal(h.view.btnType, 1);
        assert.equal(h.alerts.length, 1);
        assert.equal(h.timers.length, 1);
    }
});

test("a late import never displaces a newer selection, core or directory", async () => {
    for (const field of ["profileApplyRevision", "coreRunRevision", "profilesPath"]) {
        const h = fixture(),
            pending = deferred();
        h.view.subUrl = "https://example.invalid/profile";
        h.transport.download = () => pending.promise;
        const updating = h.owner.submit(h.view);
        if (field === "profilesPath") h.view.profilesPath = "new";
        else h.view.homeState[field]++;
        pending.resolve({ success: true, targetIndex: 0, targetTime: "profile" });
        await updating;
        assert.deepEqual(h.selected, []);
        assert.notEqual(h.view.btnType, 2);
        if (field !== "profilesPath") assert.equal(h.view.downloadNotice, "deferred");
    }
});

test("cancel or retire while waiting for the apply cannot publish a late success", async () => {
    for (const retire of [false, true]) {
        const h = fixture(),
            entered = deferred(),
            release = deferred();
        const profile = h.view.profiles[0];
        h.view.switchProfile = async () => {
            entered.resolve();
            return release.promise;
        };
        const pending = h.owner.updateSubscription(h.view, profile);
        await entered.promise;
        if (retire) h.owner.retire(h.view);
        else await h.owner.updateSubscription(h.view, profile);
        release.resolve(true);
        assert.equal(await pending, false);
        assert.ok(!h.view.downloadNotice);
        assert.deepEqual(h.alerts, []);
    }
});

test("manual, batch and thrown download failures never pass raw diagnostic text to alerts", async () => {
    const h = fixture();
    const marker = require("node:crypto").randomUUID();
    const url = `https://example.invalid/${marker}?key=${marker}`;
    h.view.profiles = [
        { url, time: "a.yml" },
        { url, time: "b.yml" }
    ];
    h.transport.download = async () => ({ success: false, message: url });
    await h.owner.all(h.view);
    h.transport.download = async () => {
        throw Error(url);
    };
    await h.owner.update(h.view, { url });
    h.view.updateConfig = async () => {
        throw Error(url);
    };
    await h.owner.updateSubscription(h.view, { url });
    assert.equal(h.alerts.length, 4);
    assert.ok(!JSON.stringify(h.alerts).includes(marker));
    assert.ok(h.alerts.every(({ content }) => content === "Localized retry message"));
    h.transport.download = async () => ({ success: false, cancelled: true, message: url });
    await h.owner.update(h.view, { url });
    h.transport.download = async () => {
        throw Error(MANUAL_STOP);
    };
    await h.owner.update(h.view, { url });
    assert.equal(h.alerts.length, 4);
});

test("default download form timers preserve browser receivers and are cancelled on retirement", async () => {
    const vm = require("node:vm");
    const fs = require("node:fs");
    const { browserTimerContext } = require("../fixtures/browser-timer-context");
    const context = browserTimerContext({
        require(name) {
            assert.equal(name, "../../../shared/core/network/profile-refresh-state");
            return require("../../main/src/shared/core/network/profile-refresh-state");
        }
    });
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
    await h.owner.updateSubscription(h.view, h.view.profiles[0]);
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

test("an earlier application settling after another download cannot erase its warning", async () => {
    const h = fixture(),
        wait = deferred(),
        started = deferred();
    h.transport.download = async ({ time }) => ({ success: true, targetTime: time });
    h.view.switchProfile = (index) => {
        if (index === 0) {
            started.resolve();
            return wait.promise;
        }
        return false;
    };
    const first = h.owner.update(h.view, { ...h.view.profiles[0], selectAfterUpdated: true });
    await started.promise;
    assert.equal(await h.owner.update(h.view, { ...h.view.profiles[1], selectAfterUpdated: true }), false);
    assert.equal(h.view.downloadNotice, "incomplete");
    wait.resolve(true);
    assert.equal(await first, true);
    assert.equal(h.view.downloadNotice, "incomplete");
});
