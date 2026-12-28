"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { reactive, computed } = require("vue");
const {
    ProfilesStateController
} = require("../../main/src/renderer/features/application-state/profiles-state-controller");
const {
    ProfileStateTransitions
} = require("../../main/src/renderer/features/application-state/profile-state-transitions");
const { createProfilesPageOptions } = require("../../main/src/renderer/features/profiles/profiles-page-options");

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

function fixture() {
    const dialog = deferred();
    const labels = new Proxy({}, { get: (_target, key) => () => String(key) });
    const workflow = createProfilesPageOptions({
        getLanguage: () => labels,
        moment: () => ({}),
        showMessageBox: () => dialog.promise
    });
    const first = { time: "one.yml", name: "one", selected: ["DIRECT"] },
        second = { time: "two.yml", name: "two" };
    const writes = [];
    const page = {
        ...workflow.methods,
        profilesPath: "isolated",
        pfs: { index: -1, files: [first, second] },
        homeState: { proxyBusy: false },
        homeOperations: {},
        $input: () => dialog.promise,
        changeProfile: (payload) => {
            writes.push(["replace", payload]);
        },
        patchProfile: (payload) => {
            writes.push(["patch", payload]);
        },
        deleteProfile: (payload) => {
            writes.push(["delete", payload]);
        }
    };
    return { page, dialog, writes, first, second, workflow };
}

test("a metadata dialog retains filename identity when another accepted operation reorders the list", async () => {
    const f = fixture();
    const editing = f.page.handleEditItem(0);
    f.page.pfs.files = [f.second, { ...f.first, selected: ["new node"] }];
    f.dialog.resolve({
        name: "renamed",
        url: "https://fixture.test/profile",
        interval: "2",
        headers: "header",
        cron: ""
    });
    await editing;
    assert.deepEqual(f.writes, [
        [
            "patch",
            {
                time: "one.yml",
                patch: {
                    name: "renamed",
                    url: "https://fixture.test/profile",
                    interval: 2,
                    headers: "header",
                    cron: ""
                }
            }
        ]
    ]);
});

test("delete confirmation follows the named profile after a reorder instead of deleting its old index", async () => {
    const f = fixture();
    const removing = f.page.handleDeleteProfile(0);
    f.page.pfs.files = [f.second, f.first];
    f.dialog.resolve({ response: 1 });
    await removing;
    assert.deepEqual(f.writes, [["delete", { index: 1 }]]);
});

test("late metadata and delete confirmations cannot recreate removed entries or cross directories", async () => {
    for (const operation of ["handleEditItem", "handleDeleteProfile"]) {
        for (const change of ["removed", "directory"]) {
            const f = fixture();
            const pending = f.page[operation](0);
            if (change === "removed") f.page.pfs.files = [f.second];
            else f.page.profilesPath = "other-folder";
            f.dialog.resolve({ name: "late", response: 1 });
            await pending;
            assert.deepEqual(f.writes, [], `${operation}/${change}`);
        }
    }
});

function dragFixture(index) {
    const f = fixture();
    const view = reactive(f.page);
    view.pfs.index = index;
    const state = reactive({ profilesPath: "isolated", profiles: view.pfs });
    const transitions = new ProfileStateTransitions().bindings();
    const context = {
        state,
        commit(_name, { profiles }) {
            state.profiles = profiles;
            view.pfs = profiles;
        }
    };
    const repository = {
        saveAsync: async () => {},
        removeAsync: async (_folder, time) => {
            const current = state.profiles;
            const next = { profiles: current };
            const index = current.files.findIndex((p) => p.time === time);
            transitions.DELETE_PROFILE(next, { index });
            return next.profiles;
        }
    };
    const controller = new ProfilesStateController({
        repository,
        reduce: (name, next, payload) => transitions[name](next, payload)
    });
    let reorder;
    view.reorderProfiles = (payload) => (reorder = controller.run(context, "REORDER_PROFILES", payload));
    const binding = computed({
        get: () => f.workflow.computed.profiles.get.call(view),
        set: (value) => f.workflow.computed.profiles.set.call(view, value)
    });
    return { ...f, view, state, controller, context, repository, binding, reordered: () => reorder };
}

test("drag binding preserves selected identity and leaves an unselected list unselected", async () => {
    for (const index of [0, -1]) {
        const f = dragFixture(index);
        f.view.handleDragStart();
        f.binding.value = [...f.binding.value].reverse();
        f.view.handleDragEnd();
        await f.reordered();
        assert.deepEqual(
            f.state.profiles.files.map((p) => p.time),
            ["two.yml", "one.yml"]
        );
        assert.equal(f.state.profiles.index, index === 0 ? 1 : -1);
        assert.equal(f.view.dragSelectedName, "");
    }
});

test("a refused reorder after an unknown startup write exposes only the localized failure", async () => {
    const f = dragFixture(0);
    const warnings = [];
    f.view.$alert = ({ content }) => warnings.push(content);
    f.state.profileSelectionUnconfirmed = true;
    f.repository.loadAsync = async () => {
        throw Error("private-read");
    };
    f.binding.value = [...f.binding.value].reverse();
    await assert.rejects(f.reordered(), { code: "CFW_PROFILE_SELECTION_UNKNOWN" });
    assert.deepEqual(warnings, ["profileUpdateFail\nprofileStartupUnknown"]);
    assert.equal(f.state.profiles.files[f.state.profiles.index].time, "one.yml");
});

test("drag queued behind deletion does not restore the removed selected profile", async () => {
    const f = dragFixture(0),
        entered = deferred(),
        release = deferred();
    f.repository.removeAsync = async () => {
        entered.resolve();
        await release.promise;
        return { index: -1, files: [f.second] };
    };
    f.view.handleDragStart();
    const deletion = f.controller.run(f.context, "DELETE_PROFILE", { index: 0 });
    await entered.promise;
    f.binding.value = [...f.binding.value].reverse();
    f.view.handleDragEnd();
    release.resolve();
    await Promise.all([deletion, f.reordered()]);
    assert.deepEqual(
        f.state.profiles.files.map((p) => p.time),
        ["two.yml"]
    );
    assert.equal(f.state.profiles.index, -1);
    assert.equal(f.view.dragSelectedName, "");
});
