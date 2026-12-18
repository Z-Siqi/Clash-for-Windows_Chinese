"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const yaml = require("../../main/node_modules/yaml");
const { createSettingsRepository } = require("../../main/src/shared/features/settings/settings-repository");

function rejectSync() {
    throw Error("synchronous settings read on native request path");
}

test("native settings reads are asynchronous and preserve defaults, saved choices and language observation", async (t) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-settings-async-"));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const { mergeSettings } = require("../../main/src/shared/features/settings/settings-defaults");
    const asynchronous = createSettingsRepository({ fs: { ...fs, readFileSync: rejectSync }, path, yaml });
    const file = path.join(home, "cfw-settings.yaml");
    for (const content of [
        null,
        "proxyCore: clash\nlanguage: 1\nrandomMixedPort: false\ncustom: 42\n",
        "[broken",
        "[]",
        "null",
        "false"
    ]) {
        if (content === null) {
            if (fs.existsSync(file)) fs.unlinkSync(file);
        } else fs.writeFileSync(file, content);
        let asyncLanguage;
        const saved = content?.startsWith("proxyCore")
            ? { proxyCore: "clash", language: 1, randomMixedPort: false, custom: 42 }
            : {};
        const expected = mergeSettings(saved);
        const actual = await asynchronous.loadAsync(home, (language) => {
            asyncLanguage = language;
        });
        assert.deepEqual(actual, expected);
        assert.equal(asyncLanguage, saved.language);
    }
    const refused = createSettingsRepository({
        fs: {
            ...fs,
            readFileSync: rejectSync,
            promises: {
                ...fs.promises,
                readFile: async () => {
                    const error = Error("synthetic denied");
                    error.code = "EACCES";
                    throw error;
                }
            }
        },
        path,
        yaml
    });
    assert.equal((await refused.loadAsync(home)).proxyCore, "mihomo");
});

test("async settings serialize snapshots, preserve previous data on failure and recover the queue", async (t) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-settings-write-"));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    let releaseFirst;
    const gate = new Promise((resolve) => {
        releaseFirst = resolve;
    });
    const snapshots = [];
    let opens = 0,
        renameFailure = false;
    const repository = createSettingsRepository({
        path,
        yaml,
        fs: {
            ...fs,
            writeFileSync: rejectSync,
            renameSync: rejectSync,
            readFileSync: rejectSync,
            promises: {
                ...fs.promises,
                async open(...args) {
                    if (++opens === 1) await gate;
                    return fs.promises.open(...args);
                },
                async rename(...args) {
                    if (renameFailure) throw Error("synthetic locked file");
                    snapshots.push(yaml.parse(await fs.promises.readFile(args[0], "utf8")));
                    return fs.promises.rename(...args);
                }
            }
        }
    });
    const first = { proxyCore: "clash", nested: { value: 1 } };
    const savingFirst = repository.saveAsync(home, first);
    first.nested.value = 9;
    const savingSecond = repository.saveAsync(home, { proxyCore: "mihomo", nested: { value: 2 } });
    const reading = repository.loadAsync(home);
    await new Promise(setImmediate);
    assert.equal(opens, 1);
    releaseFirst();
    await Promise.all([savingFirst, savingSecond]);
    assert.equal((await reading).nested.value, 2);
    assert.equal(snapshots[0].nested.value, 1);
    renameFailure = true;
    await assert.rejects(repository.saveAsync(home, { proxyCore: "clash" }), /synthetic locked/);
    assert.equal((await repository.loadAsync(home)).proxyCore, "mihomo");
    assert.deepEqual(fs.readdirSync(home), ["cfw-settings.yaml"]);
    renameFailure = false;
    await repository.saveAsync(home, { proxyCore: "clash", nested: { value: 3 } });
    assert.equal((await repository.loadAsync(home)).nested.value, 3);
});
