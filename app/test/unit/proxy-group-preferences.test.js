"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { saveProxyGroupSelection } = require("../../main/src/renderer/features/profiles/proxy-group-preferences");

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
                Other: { name: "Other", type: "Selector", now: other, all: [other] }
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
