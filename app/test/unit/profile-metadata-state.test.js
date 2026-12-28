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
        commit: (name, payload) => {
            if (name === "SET_PROFILE_SELECTION_UNCONFIRMED") {
                state.profileSelectionUnconfirmed = payload;
                return;
            }
            const { profiles } = payload;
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

test("an expired mode or proxy preference waiting in the write queue cannot patch a reselected card", async () => {
    const f = fixture(),
        saving = deferred();
    f.state.profiles.index = 0;
    let current = true;
    f.repository.saveAsync = async (_folder, profiles) => {
        f.writes.push(profiles);
        await saving.promise;
    };
    const blocked = f.controller.run(f.context, "SAVE_PROFILES");
    const preference = f.controller.run(f.context, "PATCH_PROFILE", {
        time: "one.yml",
        patch: { mode: "rule" },
        current: () => current
    });
    current = false;
    saving.resolve();
    await blocked;
    assert.equal(await preference, false);
    assert.equal(f.writes.length, 1);
    assert.equal(f.state.profiles.files[0].mode, undefined);
});

test("a completed selection resolves by identity after a queued reorder and publishes only after a matching disk read", async () => {
    const f = fixture();
    f.state.profiles.index = 0;
    let disk = structuredClone(f.state.profiles);
    const seen = [];
    f.repository.loadAsync = async () => {
        seen.push(["read", disk.index, f.state.profiles.index]);
        return structuredClone(disk);
    };
    f.repository.saveAsync = async (_folder, profiles) => {
        seen.push(["write", profiles.index, f.state.profiles.index]);
        disk = structuredClone(profiles);
    };
    const reorder = f.controller.run(f.context, "REORDER_PROFILES", { times: ["two.yml", "one.yml"] });
    const select = f.controller.run(f.context, "CHANGE_PROFILES_INDEX", { index: 1, time: "two.yml" });
    await reorder;
    assert.equal(await select, true);
    assert.equal(f.state.profiles.index, 0);
    assert.equal(disk.index, 0);
    assert.deepEqual(seen, [
        ["write", 1, 0],
        ["read", 1, 1],
        ["write", 0, 1],
        ["read", 0, 1]
    ]);
    assert.equal(await f.controller.run(f.context, "CHANGE_PROFILES_INDEX", { time: "removed.yml" }), false);
    assert.equal(seen.length, 4);
});

test("selection does not overwrite unknown index data and tolerates a lost acknowledgement only with exact readback", async () => {
    for (const outcome of ["changed", "failed", "saved-then-threw", "unreadable", "replaced", "retired"]) {
        const f = fixture();
        f.state.profiles.index = 0;
        let disk = structuredClone(f.state.profiles);
        if (outcome === "changed") disk.files[0].name = "external";
        let current = true;
        f.repository.loadAsync = async () => {
            if (outcome === "retired") current = false;
            if (outcome === "unreadable" && f.writes.length) throw Error("private read error");
            return structuredClone(disk);
        };
        f.repository.saveAsync = async (_folder, profiles) => {
            f.writes.push(profiles);
            if (outcome === "failed") throw Error("private write error");
            disk = structuredClone(profiles);
            if (outcome === "saved-then-threw") throw Error("lost acknowledgement");
            if (outcome === "replaced") disk.files[1].name = "external";
        };
        const selection = f.controller.run(f.context, "CHANGE_PROFILES_INDEX", {
            index: 1,
            time: "two.yml",
            current: () => current
        });
        if (outcome === "saved-then-threw") assert.equal(await selection, true);
        else if (outcome === "retired") assert.equal(await selection, false);
        else
            await assert.rejects(selection, {
                code: outcome === "failed" ? "CFW_PROFILE_SELECTION_UNSAVED" : "CFW_PROFILE_SELECTION_UNKNOWN"
            });
        assert.equal(f.state.profiles.index, outcome === "saved-then-threw" ? 1 : 0);
        assert.equal(f.writes.length, ["retired", "changed"].includes(outcome) ? 0 : 1);
        assert.equal(f.published.length, outcome === "saved-then-threw" ? 1 : 0);
        assert.equal(!!f.state.profileSelectionUnconfirmed, ["changed", "unreadable", "replaced"].includes(outcome));
    }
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

test("a write completed after directory replacement cannot publish into the new list even if its path is reused", async () => {
    for (const back of [true, false]) {
        const f = fixture();
        f.state.profiles.index = 0;
        const folder = f.state.profilesPath;
        let disk = structuredClone(f.state.profiles);
        f.repository.loadAsync = async () => structuredClone(disk);
        f.repository.saveAsync = async (_folder, profiles) => {
            disk = structuredClone(profiles);
            f.state.profilesPath = back ? folder : "other";
            f.state.profiles = { index: -1, files: [] };
        };
        const selected = await f.controller.run(f.context, "CHANGE_PROFILES_INDEX", { time: "two.yml" });
        assert.equal(selected, false);
        assert.equal(f.published.length, 0);
        assert.deepEqual(f.state.profiles, { index: -1, files: [] });
    }
});

test("a lost preference write reply recovers the confirmed list and permits the next mode or group change", async () => {
    for (const kind of ["mode", "selected"]) {
        const f = fixture();
        f.state.profiles.index = 0;
        let disk = structuredClone(f.state.profiles);
        let replyLost = true;
        f.repository.loadAsync = async () => structuredClone(disk);
        f.repository.saveAsync = async (_folder, profiles) => {
            disk = structuredClone(profiles);
            if (replyLost) {
                replyLost = false;
                throw Error("reply lost");
            }
        };
        const save = (value) =>
            f.controller.run(f.context, "PATCH_PROFILE", {
                time: "one.yml",
                patch: { [kind]: kind === "mode" ? value : [{ name: "group", now: value }] },
                current: () => true
            });
        assert.equal(await save("global"), true);
        assert.deepEqual(f.state.profiles, disk);
        assert.equal(await save("global"), true);
        assert.equal(await save("direct"), true);
        assert.deepEqual(f.state.profiles, disk);
        assert.equal(f.published.length, 2);
    }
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
    let disk = structuredClone(f.state.profiles);
    f.repository.loadAsync = async () => structuredClone(disk);
    f.repository.saveAsync = async (_folder, profiles) => {
        f.writes.push(profiles);
        if (f.writes.length === 1) {
            entered.resolve();
            await saving.promise;
        }
        disk = structuredClone(profiles);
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
                    sourceDigest: String(number).repeat(64),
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
    for (const result of results) {
        assert.equal(result.matchesDownload("1".repeat(64)), true);
        assert.equal(result.matchesDownload("2".repeat(64)), false);
    }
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
