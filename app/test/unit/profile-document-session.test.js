"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { ProfileDocumentSession } = require("../../main/src/renderer/features/profiles/profile-document-session");

function fixture() {
    const reads = [],
        writes = [];
    const owner = new ProfileDocumentSession({
        codec: { parse: JSON.parse, stringify: JSON.stringify },
        repository: {
            readProfile: (folder, name) =>
                new Promise((resolve, reject) => reads.push({ folder, name, resolve, reject })),
            writeProfile: async (folder, name, source) => {
                writes.push({ folder, name, source });
            }
        }
    });
    const view = { profilesPath: "virtual", profileName: "first.yml" };
    return { owner, view, reads, writes };
}

test("document reads belong to the latest request for the same editor and profile", async () => {
    const f = fixture();
    const old = f.owner.read(f.view),
        current = f.owner.read(f.view);
    f.reads[1].resolve('{"name":"current"}');
    assert.deepEqual(await current, { name: "current" });
    f.reads[0].resolve('{"name":"old"}');
    assert.equal(await old, null);
    const changed = f.owner.read(f.view);
    f.view.profileName = "second.yml";
    f.reads[2].resolve('{"name":"old file"}');
    assert.equal(await changed, null);
});

test("retiring an editor while reading prevents its read-modify-write operation", async () => {
    const f = fixture();
    const update = f.owner.update(f.view, (document) => {
        document.rules = ["MATCH,REJECT"];
    });
    await Promise.resolve();
    f.owner.retire(f.view);
    f.reads[0].resolve('{"rules":[]}');
    assert.equal(await update, false);
    assert.deepEqual(f.writes, []);
    assert.equal(await f.owner.read(f.view), null);
    assert.equal(await f.owner.write(f.view, {}), false);
});

test("an accepted write keeps its original file and cannot complete a replacement editor", async () => {
    let finish;
    const writes = [];
    const owner = new ProfileDocumentSession({
        codec: { parse: JSON.parse, stringify: JSON.stringify },
        repository: {
            readProfile: () => "{}",
            writeProfile: (folder, name, source) =>
                new Promise((resolve) => {
                    writes.push({ folder, name, source });
                    finish = resolve;
                })
        }
    });
    const view = { profilesPath: "first-folder", profileName: "first.yml" };
    await owner.read(view);
    const saving = owner.write(view, { rules: ["MATCH,DIRECT"] });
    await Promise.resolve();
    view.profilesPath = "second-folder";
    view.profileName = "second.yml";
    finish();
    assert.equal(await saving, false);
    assert.deepEqual(writes, [{ folder: "first-folder", name: "first.yml", source: '{"rules":["MATCH,DIRECT"]}' }]);
});

test("non-mapping profile documents cannot be saved as an empty graphical rule list", async () => {
    for (const source of ["null", "[]", "3"]) {
        const f = fixture();
        const updating = f.owner.update(f.view, (document) => {
            document.rules = [];
        });
        await Promise.resolve();
        f.reads[0].resolve(source);
        await assert.rejects(updating, /YAML mapping/);
        assert.deepEqual(f.writes, []);
    }
});

test("an obsolete rejected read cannot clear the latest successfully loaded identity", async () => {
    const f = fixture();
    const old = f.owner.read(f.view),
        current = f.owner.read(f.view);
    f.reads[1].resolve('{"rules":[]}');
    await current;
    f.reads[0].reject(Error("old unavailable read"));
    assert.equal(await old, null);
    assert.equal(f.owner.isLoaded(f.view), true);
    f.view.profileName = "replacement.yml";
    assert.equal(f.owner.isLoaded(f.view), false);
    assert.equal(await f.owner.write(f.view, { rules: ["MATCH,REJECT"] }), false);
    assert.deepEqual(f.writes, []);
});

function delayedWrites() {
    let saved = "{}";
    const writes = [];
    const owner = new ProfileDocumentSession({
        codec: { parse: JSON.parse, stringify: JSON.stringify },
        repository: {
            readProfile: () => saved,
            writeProfile: (folder, name, source) =>
                new Promise((resolve, reject) => {
                    writes.push({
                        folder,
                        name,
                        source,
                        reject,
                        finish() {
                            saved = source;
                            resolve();
                        }
                    });
                })
        }
    });
    return {
        owner,
        writes,
        view: { profilesPath: "virtual", profileName: "same.yml" },
        saved: () => JSON.parse(saved)
    };
}

test("same-file saves retain click order and capture each accepted snapshot before later edits", async () => {
    const f = delayedWrites();
    await f.owner.read(f.view);
    const document = { rules: ["MATCH,DIRECT"] };
    const first = f.owner.write(f.view, document);
    document.rules = ["MATCH,REJECT"];
    const second = f.owner.write(f.view, document);
    await new Promise(setImmediate);
    assert.equal(f.writes.length, 1, "a later native write cannot overtake the accepted earlier save");
    assert.deepEqual(JSON.parse(f.writes[0].source).rules, ["MATCH,DIRECT"]);
    f.writes[0].finish();
    await first;
    await new Promise(setImmediate);
    assert.equal(f.writes.length, 2);
    f.writes[1].finish();
    await second;
    assert.deepEqual(f.saved().rules, ["MATCH,REJECT"]);
});

test("queued read-modify-write edits preserve both changes and recover after a rejected save", async () => {
    const f = delayedWrites();
    const first = f.owner.update(f.view, (document) => {
        document.first = true;
    });
    const second = f.owner.update(f.view, (document) => {
        document.second = true;
    });
    await new Promise(setImmediate);
    assert.equal(f.writes.length, 1);
    f.writes[0].finish();
    await first;
    await new Promise(setImmediate);
    assert.deepEqual(JSON.parse(f.writes[1].source), { first: true, second: true });
    f.writes[1].finish();
    await second;
    const failed = f.owner.update(f.view, (document) => {
        document.failed = true;
    });
    const rejection = assert.rejects(failed, /write rejected/);
    const recovery = f.owner.update(f.view, (document) => {
        document.recovered = true;
    });
    await new Promise(setImmediate);
    f.writes[2].reject(Error("write rejected"));
    await rejection;
    await new Promise(setImmediate);
    assert.deepEqual(JSON.parse(f.writes[3].source), { first: true, second: true, recovered: true });
    f.writes[3].finish();
    assert.equal(await recovery, true);
});

test("retirement preserves an already submitted write but drops later queued work", async () => {
    const f = delayedWrites();
    const first = f.owner.update(f.view, (document) => {
        document.first = true;
    });
    const later = f.owner.update(f.view, (document) => {
        document.later = true;
    });
    await new Promise(setImmediate);
    assert.equal(f.writes.length, 1);
    f.owner.retire(f.view);
    f.writes[0].finish();
    assert.equal(await first, false);
    assert.equal(await later, false);
    assert.equal(f.writes.length, 1);
    assert.deepEqual(f.saved(), { first: true });
});

test("different editor sessions sharing a repository wait for its accepted same-file save", async () => {
    let saved = "{}",
        finish;
    const writes = [];
    const repository = {
        readProfile: () => saved,
        writeProfile: (_folder, _name, source) =>
            new Promise((resolve) => {
                writes.push(source);
                finish = () => {
                    saved = source;
                    resolve();
                };
            })
    };
    const first = new ProfileDocumentSession({ repository, codec: { parse: JSON.parse, stringify: JSON.stringify } });
    const second = new ProfileDocumentSession({ repository, codec: { parse: JSON.parse, stringify: JSON.stringify } });
    const oldView = { profilesPath: "virtual", profileName: "same.yml" },
        nextView = { ...oldView };
    await first.read(oldView);
    const saving = first.write(oldView, { original: true });
    await new Promise(setImmediate);
    first.retire(oldView);
    let readCompleted = false;
    const read = second.read(nextView).then((document) => {
        readCompleted = true;
        return document;
    });
    const editing = second.update(nextView, (document) => {
        document.newRule = true;
    });
    await new Promise(setImmediate);
    assert.equal(readCompleted, false, "the replacement editor cannot load before the previous accepted save settles");
    assert.equal(writes.length, 1);
    finish();
    assert.equal(await saving, false);
    assert.deepEqual(await read, { original: true });
    await new Promise(setImmediate);
    assert.equal(writes.length, 2);
    assert.deepEqual(JSON.parse(writes[1]), { original: true, newRule: true });
    finish();
    assert.equal(await editing, true);
});
