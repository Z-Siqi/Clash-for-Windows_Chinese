"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
    ProfileSelectionController
} = require("../../main/src/renderer/features/profiles/profile-selection-controller");

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

function fixture() {
    const writes = [],
        dialogs = [],
        edited = [];
    const feedback = {
        labels: {
            couldNotSwitchProfile: () => "Could not switch",
            editInTextMode: () => ["Cancel", "Edit"],
            ok: () => "OK"
        },
        showDialog: async (options) => {
            dialogs.push(options);
            return { response: 0 };
        }
    };
    const owner = new ProfileSelectionController({ feedback });
    const view = {
        pfs: { index: 0, files: [{ time: "0.yml" }, { time: "1.yml" }, { time: "2.yml" }] },
        homeState: { proxyBusy: false },
        loadingProfileIndex: [],
        settings: {},
        clashApi: { closeConnections: async () => {} },
        homeOperations: {
            requestProfileSelection: (action) => action(),
            refreshProfile: async () => ({ success: true })
        },
        async changeProfilesIndex({ index }) {
            writes.push(index);
            this.pfs = { ...this.pfs, index };
        },
        switchProfile: (index) => owner.switch(view, index),
        openProfile: (profile) => edited.push(profile)
    };
    return { owner, view, feedback, writes, dialogs, edited };
}

test("manual selection reserves immediately across cached views and publishes only after accepted persistence", async () => {
    const h = fixture(),
        persistence = deferred();
    const commit = h.view.changeProfilesIndex.bind(h.view);
    let attempts = 0;
    h.view.changeProfilesIndex = async (payload) => {
        attempts++;
        await persistence.promise;
        return commit(payload);
    };
    const first = h.owner.select(h.view, 1);
    assert.equal(h.owner.isClicked(h.view.homeOperations), true);
    assert.deepEqual(h.view.loadingProfileIndex, [1]);
    assert.equal(h.view.pfs.index, 0);
    const cached = { ...h.view, loadingProfileIndex: [] };
    assert.equal(await h.owner.select(cached, 2), false);
    assert.equal(attempts, 1);
    persistence.resolve();
    assert.equal(await first, true);
    assert.deepEqual(h.writes, [1]);
    assert.deepEqual(h.view.loadingProfileIndex, []);
    assert.equal(h.owner.isClicked(h.view.homeOperations), false);
});

test("an active programmatic application blocks a manual click before busy state has rendered", async () => {
    const h = fixture(),
        applied = deferred();
    h.view.homeOperations.refreshProfile = () => applied.promise;
    const first = h.owner.switch(h.view, 1);
    assert.equal(await h.owner.select(h.view, 2), false);
    applied.resolve({ success: true });
    assert.equal(await first, true);
    assert.deepEqual(h.writes, [1]);
});

test("a persistence rejection preserves selection, releases its reservation and permits the next accepted selection", async () => {
    const h = fixture();
    const commit = h.view.changeProfilesIndex.bind(h.view);
    let fail = true,
        applications = 0;
    h.view.changeProfilesIndex = (payload) => {
        if (fail) throw Error("Isolated write failed");
        return commit(payload);
    };
    h.view.homeOperations.refreshProfile = async () => {
        applications++;
        return { success: true };
    };
    assert.equal(await h.owner.select(h.view, 1), false);
    assert.equal(h.view.pfs.index, 0);
    assert.deepEqual(h.writes, []);
    assert.deepEqual(h.view.loadingProfileIndex, []);
    assert.equal(applications, 0);
    assert.equal(h.dialogs[0].detail, "Isolated write failed");
    fail = false;
    assert.equal(await h.owner.select(h.view, 2), true);
    assert.deepEqual(h.writes, [2]);
});

test("an older error dialog cannot roll back or edit a newer A to B to A selection", async () => {
    const h = fixture(),
        dialog = deferred(),
        opened = deferred();
    h.feedback.showDialog = () => {
        opened.resolve();
        return dialog.promise;
    };
    let applications = 0;
    h.view.homeOperations.refreshProfile = async () => ({ success: ++applications !== 1, message: "Invalid profile" });
    const old = h.owner.switch(h.view, 1);
    await opened.promise;
    assert.equal(await h.owner.switch(h.view, 0), true);
    assert.equal(await h.owner.switch(h.view, 1), true);
    dialog.resolve({ response: 1 });
    assert.equal(await old, false);
    assert.equal(h.view.pfs.index, 1);
    assert.deepEqual(h.writes, [1, 0, 1]);
    assert.deepEqual(h.edited, []);
});

test("failed application restores the confirmed profile identity or retains a Core-applied selection", async () => {
    for (const [result, expected] of [
        [{ success: false, rolledBack: true, restoredProfileTime: "0.yml" }, 0],
        [{ success: false, coreApplied: true }, 1],
        [{ success: false }, -1]
    ]) {
        const h = fixture();
        h.view.homeOperations.refreshProfile = async () => result;
        assert.equal(await h.owner.select(h.view, 1), false);
        assert.equal(h.view.pfs.index, expected);
    }
});

test("an empty rejection remains a visible failure with no technical undefined detail", async () => {
    const h = fixture();
    h.view.changeProfilesIndex = () => Promise.reject();
    assert.equal(await h.owner.select(h.view, 1), false);
    assert.equal(h.dialogs[0].detail, "");
    assert.equal(h.view.pfs.index, 0);
    assert.equal(h.owner.isClicked(h.view.homeOperations), false);
});
