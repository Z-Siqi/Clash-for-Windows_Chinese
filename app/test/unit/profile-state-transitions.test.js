"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
    ProfileStateTransitions
} = require("../../main/src/renderer/features/application-state/profile-state-transitions");

function fixture(index = 1) {
    const files = Object.freeze([
        Object.freeze({ time: "one.yml", selected: Object.freeze([{ name: "group", now: "DIRECT" }]) }),
        Object.freeze({ time: "two.yml", mode: "global" }),
        Object.freeze({ time: "three.yml", custom: "preserved" })
    ]);
    return { profiles: Object.freeze({ files, index, customListMetadata: { retained: true } }) };
}

test("profile transitions preserve list metadata and prior snapshots across accepted edits", () => {
    const owner = new ProfileStateTransitions();
    const state = fixture();
    const previous = state.profiles;
    owner.replace(state, { index: 1, profile: { ...state.profiles.files[1], name: "renamed" } });
    owner.append(state, { profile: { time: "four.yml", custom: "new" } });
    owner.select(state, { index: 3 });
    assert.equal(state.profiles.customListMetadata, previous.customListMetadata);
    assert.equal(state.profiles.files[0], previous.files[0]);
    assert.equal(state.profiles.files[0].selected[0].now, "DIRECT");
    assert.equal(state.profiles.files[1].name, "renamed");
    assert.equal(previous.files[1].name, undefined);
    assert.equal(previous.files.length, 3);
    assert.equal(previous.index, 1);
    assert.equal(state.profiles.index, 3);
    owner.replaceFiles(state, { profiles: [state.profiles.files[0]] });
    assert.equal(state.profiles.customListMetadata, previous.customListMetadata);
    assert.equal(state.profiles.files.length, 1);
});

test("removal preserves selection identity on either side and clears the removed selection", () => {
    const owner = new ProfileStateTransitions();
    for (const [selected, removed, expected] of [
        [2, 0, 1],
        [0, 2, 0],
        [1, 1, -1]
    ]) {
        const state = fixture(selected);
        const previous = state.profiles;
        owner.remove(state, { index: removed });
        assert.equal(state.profiles.index, expected);
        assert.equal(previous.files.length, 3);
        assert.equal(state.profiles.files.length, 2);
        if (expected !== -1) assert.equal(state.profiles.files[expected], previous.files[selected]);
    }
});

test("Vuex bindings share the owner behavior and retain compatibility no-ops", () => {
    const mutations = new ProfileStateTransitions().bindings();
    const state = fixture();
    const previous = state.profiles;
    mutations.SAVE_PROFILES();
    mutations.CHANGE_PROFILE(state, { index: 0 });
    mutations.APPEND_PROFILE(state, {});
    assert.equal(state.profiles, previous);
    const loaded = { files: [], index: -1, retained: "loaded metadata" };
    mutations.LOAD_PROFILES(state, { profiles: loaded });
    assert.equal(state.profiles, loaded);
});
