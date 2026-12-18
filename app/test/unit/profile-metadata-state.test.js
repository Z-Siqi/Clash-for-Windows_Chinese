"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
    ProfilesStateController
} = require("../../main/src/renderer/features/application-state/profiles-state-controller");
const {
    ProfileStateTransitions
} = require("../../main/src/renderer/features/application-state/profile-state-transitions");

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

function fixture() {
    const first = { time: "one.yml", name: "one", custom: { retained: true }, selected: ["DIRECT"] };
    const second = { time: "two.yml", name: "two" };
    const state = { profilesPath: "isolated", profiles: { index: -1, files: [first, second], customList: true } };
    const writes = [],
        published = [];
    const repository = {
        saveAsync: async (_folder, profiles) => {
            writes.push(profiles);
        },
        removeAsync: async () => ({ ...state.profiles, files: [second] })
    };
    const transitions = new ProfileStateTransitions().bindings();
    const controller = new ProfilesStateController({
        repository,
        reduce: (name, next, payload) => transitions[name](next, payload)
    });
    const context = {
        state,
        commit: (_name, { profiles }) => {
            published.push(profiles);
            state.profiles = profiles;
        }
    };
    return { first, second, state, repository, controller, context, writes, published };
}

test("metadata patches resolve file identity after earlier durable reorders and retain newer selection metadata", async () => {
    const f = fixture(),
        saving = deferred(),
        entered = deferred();
    const latestFirst = { ...f.first, selected: ["new-node"], headers: "new header" };
    f.repository.saveAsync = async (_folder, profiles) => {
        f.writes.push(profiles);
        if (f.writes.length === 1) {
            entered.resolve();
            await saving.promise;
        }
    };
    const reorder = f.controller.run(f.context, "CHANGE_PROFILES", { profiles: [f.second, latestFirst] });
    await entered.promise;
    const editing = f.controller.run(f.context, "PATCH_PROFILE", {
        time: "one.yml",
        patch: { name: "renamed", time: "forged.yml" }
    });
    assert.equal(f.state.profiles.files[0], f.first, "no publication before persistence");
    saving.resolve();
    await reorder;
    assert.equal(await editing, true);
    assert.equal(f.state.profiles.files[0], f.second);
    assert.deepEqual(f.state.profiles.files[1], { ...latestFirst, name: "renamed" });
    assert.equal(f.state.profiles.customList, true);
    assert.equal(f.first.name, "one");
    assert.equal(f.published.length, 2);
});

test("a removed metadata target cannot be recreated or overwrite another profile", async () => {
    const f = fixture();
    await f.controller.run(f.context, "DELETE_PROFILE", { index: 0 });
    assert.equal(
        await f.controller.run(f.context, "PATCH_PROFILE", { time: "one.yml", patch: { name: "late" } }),
        false
    );
    assert.deepEqual(f.state.profiles.files, [f.second]);
    assert.equal(f.writes.length, 0);
    assert.equal(f.published.length, 1);
});

test("failed metadata persistence leaves visible state intact and does not poison the next accepted edit", async () => {
    const f = fixture();
    const failure = Error("write failed");
    f.repository.saveAsync = async () => {
        throw failure;
    };
    await assert.rejects(
        f.controller.run(f.context, "PATCH_PROFILE", { time: "one.yml", patch: { name: "failed" } }),
        failure
    );
    assert.equal(f.state.profiles.files[0], f.first);
    assert.equal(f.published.length, 0);
    f.repository.saveAsync = async () => {};
    assert.equal(
        await f.controller.run(f.context, "PATCH_PROFILE", { time: "one.yml", patch: { name: "accepted" } }),
        true
    );
    assert.equal(f.state.profiles.files[0].name, "accepted");
});

test("queued drag order preserves intervening edits, additions and the selected identity", async () => {
    const f = fixture();
    f.state.profiles.index = 0;
    const saving = deferred(),
        entered = deferred();
    f.repository.saveAsync = async (_folder, profiles) => {
        f.writes.push(profiles);
        if (f.writes.length === 1) {
            entered.resolve();
            await saving.promise;
        }
    };
    const edit = f.controller.run(f.context, "PATCH_PROFILE", { time: "one.yml", patch: { name: "updated" } });
    await entered.promise;
    const append = f.controller.run(f.context, "APPEND_PROFILE", { profile: { time: "three.yml", name: "three" } });
    const reorder = f.controller.run(f.context, "REORDER_PROFILES", { times: ["two.yml", "one.yml"] });
    saving.resolve();
    await Promise.all([edit, append, reorder]);
    assert.deepEqual(
        f.state.profiles.files.map((p) => p.time),
        ["two.yml", "one.yml", "three.yml"]
    );
    assert.equal(f.state.profiles.files[1].name, "updated");
    assert.equal(f.state.profiles.index, 1);
});

test("queued download patch follows the filename through reorder and cannot resurrect a deletion", async () => {
    const f = fixture(),
        saving = deferred(),
        entered = deferred();
    f.repository.saveAsync = async (_folder, profiles) => {
        f.writes.push(profiles);
        if (f.writes.length === 1) {
            entered.resolve();
            await saving.promise;
        }
    };
    const reorder = f.controller.run(f.context, "REORDER_PROFILES", { times: ["two.yml", "one.yml"] });
    await entered.promise;
    const download = f.controller.run(f.context, "PATCH_PROFILE", { time: "one.yml", patch: { homeWeb: "new" } });
    saving.resolve();
    await Promise.all([reorder, download]);
    assert.equal(f.state.profiles.files[1].homeWeb, "new");
    assert.equal(f.state.profiles.files[0].homeWeb, undefined);
    await f.controller.run(f.context, "DELETE_PROFILE", { index: 1 });
    assert.equal(
        await f.controller.run(f.context, "PATCH_PROFILE", { time: "one.yml", patch: { homeWeb: "late" } }),
        false
    );
    assert.deepEqual(
        f.state.profiles.files.map((p) => p.time),
        ["two.yml"]
    );
});

test("concurrent new downloads arbitrate their URL after the first durable append", async () => {
    const f = fixture(),
        saving = deferred(),
        entered = deferred();
    const { createProfileDownloadClient } = require("../../main/src/renderer/core/native/profile-download-client");
    f.repository.saveAsync = async (_folder, profiles) => {
        f.writes.push(profiles);
        if (f.writes.length === 1) {
            entered.resolve();
            await saving.promise;
        }
    };
    let count = 0;
    const discarded = [];
    const client = createProfileDownloadClient({
        getLanguage: () => 0,
        discardDownload: async (folder, time) => discarded.push([folder, time]),
        store: {
            state: {
                app: {
                    clashPath: "fixture",
                    profilesPath: "fixture/profiles",
                    get profiles() {
                        return f.state.profiles;
                    }
                }
            },
            dispatch: (name, payload) => f.controller.run(f.context, name, payload)
        },
        ipcRenderer: {
            async invoke() {
                const number = ++count;
                return {
                    result: { success: true },
                    mutations: [
                        {
                            type: "APPEND_PROFILE",
                            payload: {
                                profile: {
                                    time: number === 1 ? "new-one.yml" : "new-two.yml",
                                    url: "https://example.invalid/new",
                                    name: "download",
                                    selected: [],
                                    homeWeb: "web-" + number
                                }
                            }
                        }
                    ]
                };
            }
        }
    });
    const first = client.downloadProfile({ url: "https://example.invalid/new" });
    await entered.promise;
    const second = client.downloadProfile({ url: "https://example.invalid/new" });
    await new Promise((resolve) => setImmediate(resolve));
    saving.resolve();
    const results = await Promise.all([first, second]);
    assert.deepEqual(discarded, [["fixture/profiles", "new-two.yml"]]);
    assert.equal(f.state.profiles.files.length, 3);
    assert.equal(f.state.profiles.files[2].time, "new-one.yml");
    assert.equal(f.state.profiles.files[2].homeWeb, "web-1");
    assert.equal(f.state.profiles.index, -1);
    assert.deepEqual(
        results.map((result) => result.targetIndex),
        [2, 2]
    );
});

test("download arbitration leaves manually duplicated URLs and their identities intact", async () => {
    const f = fixture();
    f.state.profiles = {
        ...f.state.profiles,
        index: 1,
        files: [
            { ...f.first, url: "same" },
            { ...f.second, url: "same" }
        ]
    };
    await f.controller.run(f.context, "ACCEPT_DOWNLOADED_PROFILE", {
        profile: {
            time: "new.yml",
            url: "same",
            name: "incoming",
            homeWeb: "updated"
        }
    });
    assert.deepEqual(
        f.state.profiles.files.map((p) => p.time),
        ["one.yml", "two.yml"]
    );
    assert.equal(f.state.profiles.files[0].name, "one");
    assert.equal(f.state.profiles.files[1].name, "two");
    assert.equal(f.state.profiles.index, 1);
    await f.controller.run(f.context, "PATCH_PROFILE", { time: "two.yml", patch: { homeWeb: "second" } });
    assert.equal(f.state.profiles.files[1].homeWeb, "second");
});
