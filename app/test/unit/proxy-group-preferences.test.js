"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { saveProxyGroupSelection } = require("../../main/src/renderer/features/profiles/proxy-group-preferences");

test("a self-referencing GLOBAL is neither replayed nor imported from a legacy table", async () => {
    const { savedProxyChoices } = require("../../main/src/renderer/features/profiles/proxy-group-preferences");
    const invalid = { name: "GLOBAL", now: "GLOBAL" };
    const valid = { name: "GLOBAL", now: "DIRECT" };
    assert.deepEqual(savedProxyChoices([invalid, valid]), [valid]);
    let saved;
    await saveProxyGroupSelection({
        getProfiles: () => ({ index: 0, files: [{ time: "profile.yaml" }] }),
        clashApi: {
            getProxies: async () => ({ status: 200, data: { proxies: { GLOBAL: { ...invalid, type: "Selector" } } } })
        },
        saveSelected: (rows) => {
            saved = rows;
        }
    });
    assert.deepEqual(saved, []);
});

test("automatic groups persist only explicit fixed choices and a confirmed release removes the preference", async () => {
    const { unsavedProxyGroups } = require("../../main/src/renderer/features/profiles/proxy-group-preferences");
    const file = { time: "fixture", selected: [] };
    const group = { name: "Auto", type: "URLTest", now: "fast", fixed: "", all: ["manual", "fast"] };
    const api = { getProxies: async () => ({ status: 200, data: { proxies: { Auto: group } } }) };
    const save = (now) =>
        saveProxyGroupSelection({
            getProfiles: () => ({ index: 0, files: [file] }),
            clashApi: api,
            choice: now === undefined ? undefined : { name: "Auto", now },
            saveSelected: (selected) => {
                file.selected = selected;
            }
        });
    await save();
    assert.deepEqual(file.selected, []);
    assert.equal(await save("fast"), false);
    group.fixed = "manual";
    assert.equal(await save("manual"), true);
    assert.deepEqual(file.selected, [{ name: "Auto", now: "manual", fixed: true }]);
    assert.equal(await save(""), false);
    assert.deepEqual(unsavedProxyGroups(file.selected, new Map([["Auto", ""]])), ["Auto"]);
    group.fixed = "";
    assert.equal(await save(""), true);
    assert.deepEqual(file.selected, []);
    assert.deepEqual(unsavedProxyGroups(file.selected, new Map([["Auto", ""]])), []);
});

test("an explicit choice never imports fallback values for other groups or drops absent groups", async () => {
    const entry = {
        time: "file",
        selected: [
            { name: "Removed", now: "old" },
            { name: "Primary", now: "old" },
            { name: "Other", now: "first" }
        ]
    };
    const snapshots = [];
    const writes = [];
    const clashApi = { getProxies: () => new Promise((resolve) => snapshots.push(resolve)) };
    const choose = (name, now, current = () => true) =>
        saveProxyGroupSelection({
            clashApi,
            current,
            choice: { name, now },
            getProfiles: () => ({ index: 0, files: [entry] }),
            async saveSelected(selected) {
                writes.push(selected);
                entry.selected = selected;
            }
        });
    const reply = (primary, other) => ({
        status: 200,
        data: {
            proxies: {
                Primary: { name: "Primary", type: "Selector", now: primary, all: [primary] },
                Other: { name: "Other", type: "Selector", now: other, all: [other] },
                GLOBAL: { name: "GLOBAL", type: "Selector", now: "DIRECT", all: ["DIRECT"] },
                Auto: { name: "Auto", type: "URLTest", now: "best", fixed: "external", all: ["best", "external"] }
            }
        }
    });
    const choices = () => Object.fromEntries(entry.selected.map(({ name, now }) => [name, now]));
    const other = choose("Other", "second");
    snapshots.shift()(reply("fallback", "second"));
    assert.equal(await other, true);
    assert.deepEqual(choices(), { Removed: "old", Primary: "old", Other: "second" });
    const first = choose("Primary", "fallback");
    const second = choose("Other", "third");
    snapshots.pop()(reply("fallback", "third"));
    assert.equal(await second, true);
    snapshots.shift()(reply("fallback", "second"));
    await first;
    assert.deepEqual(choices(), { Removed: "old", Primary: "fallback", Other: "third" });
    assert.equal(writes.length, 2);
    const refused = choose("Primary", "next");
    snapshots.shift()(reply("fallback", "third"));
    assert.equal(await refused, false);
    assert.equal(writes.length, 2);
    let valid = true;
    const retired = choose("Primary", "next", () => valid);
    valid = false;
    const current = choose("Other", "fourth");
    snapshots.pop()(reply("next", "fourth"));
    await current;
    snapshots.shift()(reply("next", "third"));
    await retired;
    assert.deepEqual(choices(), { Removed: "old", Primary: "fallback", Other: "fourth" });
    assert.equal(writes.length, 3);
});

test("a pending manual pin requires live fixed evidence and never settles on a coincidental selector value", () => {
    const { confirmProxyChoices } = require("../../main/src/renderer/features/profiles/proxy-group-preferences");
    const choice = { name: "Auto", now: "manual", fixed: true };
    const status = { unrestored: [choice] };
    const config = { "proxy-groups": [{ name: "Auto", type: "url-test", proxies: ["manual", "fast"] }] };
    const snapshot = (fields) => ({
        status: 200,
        data: {
            proxies: {
                GLOBAL: { name: "GLOBAL", type: "Selector" },
                Auto: { name: "Auto", all: ["manual", "fast"], now: "manual", ...fields }
            }
        }
    });
    for (const fields of [{ type: "URLTest" }, { type: "Selector" }, { type: "URLTest", fixed: "" }]) {
        confirmProxyChoices(status, snapshot(fields), undefined, config);
        assert.deepEqual(status.unrestored, [choice]);
    }
    confirmProxyChoices(status, snapshot({ type: "URLTest", now: "fast", fixed: "manual" }), undefined, config);
    assert.deepEqual(status.unrestored, []);
});

test("selection persistence discards older core snapshots across fresh callback closures", async () => {
    const pending = [];
    const clashApi = { getProxies: () => new Promise((resolve) => pending.push(resolve)) };
    const profiles = { index: 0, files: [{ time: "profile.yaml", selected: [] }] };
    const changes = [];
    const save = () =>
        saveProxyGroupSelection({
            clashApi,
            getProfiles: () => profiles,
            saveSelected: (selected) => {
                profiles.files[0].selected = selected;
                changes.push(selected);
            }
        });
    const first = save(),
        second = save();
    const response = (auto, other) => ({
        data: {
            proxies: {
                Auto: { name: "Auto", type: "Selector", now: auto },
                Other: { name: "Other", type: "Selector", now: other }
            }
        }
    });
    pending[1](response("latest", "new"));
    await second;
    pending[0](response("earlier", "old"));
    await first;
    assert.deepEqual(changes, [
        [
            { name: "Auto", now: "latest" },
            { name: "Other", now: "new" }
        ]
    ]);
});

test("selection persistence remains independent for different core API owners", async () => {
    const pending = [],
        changes = [];
    const profiles = { index: 0, files: [{ time: "profile.yaml" }] };
    const saves = ["one", "two"].map((now) =>
        saveProxyGroupSelection({
            getProfiles: () => profiles,
            clashApi: {
                getProxies: () =>
                    new Promise((resolve) =>
                        pending.push(() =>
                            resolve({ data: { proxies: { Auto: { name: "Auto", type: "Selector", now } } } })
                        )
                    )
            },
            saveSelected: (selected) => changes.push(selected[0].now)
        })
    );
    pending[1]();
    pending[0]();
    await Promise.all(saves);
    assert.deepEqual(changes, ["two", "one"]);
});

test("a moved selector needs a current session and writes only at the confirmed new index", async () => {
    for (const current of [undefined, () => false, () => true]) {
        const active = { time: "profile.yaml", name: "before" };
        const other = { time: "other.yaml" };
        let list = { index: 0, files: [active, other] };
        const saved = [];
        await saveProxyGroupSelection({
            current,
            getProfiles: () => list,
            clashApi: {
                async getProxies() {
                    list = { index: 1, files: [other, { ...active, name: "after" }] };
                    return { data: { proxies: { group: { type: "Selector", name: "group", now: "selected" } } } };
                }
            },
            saveSelected: (selected) => saved.push([list.index, list.files[list.index].name, selected[0].now])
        });
        assert.deepEqual(saved, current?.() ? [[1, "after", "selected"]] : []);
    }
});

test("saving a selector reads only the owning file identity and never copies unrelated entry fields", async () => {
    let extraReads = 0;
    const file = {
        time: "a.yml",
        get unrelated() {
            extraReads++;
            return "unused";
        }
    };
    const writes = [];
    const saved = await saveProxyGroupSelection({
        getProfiles: () => ({ index: 0, files: [file] }),
        clashApi: {
            getProxies: async () => ({
                data: { proxies: { group: { type: "Selector", name: "group", now: "choice" } } }
            })
        },
        saveSelected: (...args) => writes.push(args)
    });
    assert.equal(saved, true);
    assert.deepEqual(writes, [[[{ name: "group", now: "choice" }]]]);
    assert.equal(extraReads, 0);
});
