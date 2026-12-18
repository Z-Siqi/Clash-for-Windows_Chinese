"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const yaml = require("../../main/node_modules/yaml");
const cloneDeep = require("../../main/node_modules/lodash/cloneDeep");
const { createSettingsRepository } = require("../../main/src/shared/features/settings/settings-repository");
const { createProfilesRepository } = require("../../main/src/shared/features/profiles/profiles-repository");
const { createSettingsProxy } = require("../../main/src/renderer/features/settings/settings-proxy");
const { updateYamlValueAsync } = require("../../main/src/shared/core/storage/yaml-file");
const { createJsonCache } = require("../../main/src/shared/core/storage/json-cache");

test("atomic settings writes preserve existing data on rename failure and remove temporary files", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-settings-"));
    try {
        const repo = createSettingsRepository({ fs, path, yaml });
        await repo.saveAsync(home, { proxyCore: "clash", custom: [1], randomMixedPort: false });
        const before = fs.readFileSync(path.join(home, "cfw-settings.yaml"), "utf8");
        const failing = createSettingsRepository({
            fs: {
                ...fs,
                promises: {
                    ...fs.promises,
                    async rename() {
                        throw Error("locked");
                    }
                }
            },
            path,
            yaml
        });
        await assert.rejects(failing.saveAsync(home, { proxyCore: "mihomo" }), /locked/);
        assert.equal(fs.readFileSync(path.join(home, "cfw-settings.yaml"), "utf8"), before);
        assert.deepEqual(fs.readdirSync(home), ["cfw-settings.yaml"]);
        assert.equal((await repo.loadAsync(home)).proxyCore, "clash");
        await assert.rejects(repo.saveAsync("", {}), /not initialized/);
    } finally {
        fs.rmSync(home, { recursive: true, force: true });
    }
});

test("settings proxies preserve concurrent edits and do not publish failed saves", () => {
    let settings = { first: 0, second: 0, nested: { value: 1 } };
    let fail = false;
    const make = () =>
        createSettingsProxy({
            getSettings: () => settings,
            cloneDeep,
            saveSettings: (value) => {
                if (fail) throw Error("disk");
                settings = value;
            }
        });
    const a = make(),
        b = make();
    a.first = 1;
    b.second = 2;
    assert.deepEqual(settings, { first: 1, second: 2, nested: { value: 1 } });
    a.nested.value = 3;
    assert.equal(settings.nested.value, 1);
    fail = true;
    assert.throws(() => {
        b.second = 9;
    }, /disk/);
    assert.equal(settings.second, 2);
    assert.equal(b.second, 2);
});

test("profile lists round-trip YAML aliases and reject invalid list shapes", async (t) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-profile-list-"));
    t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    const repo = createProfilesRepository({ fs, path, yaml });
    const file = path.join(folder, "list.yml");
    fs.writeFileSync(file, "files: &files []\nindex: -1\ncopy: *files\n");
    assert.deepEqual(await repo.loadAsync(folder), { files: [], index: -1, copy: [] });
    for (const source of ["null", "[broken"]) {
        fs.writeFileSync(file, source);
        await assert.rejects(repo.loadAsync(folder), { code: "CFW_PROFILES_INVALID" });
    }
    fs.unlinkSync(file);
    await assert.rejects(repo.loadAsync(folder), { code: "CFW_PROFILES_READ_MISSING" });
});

test("YAML updates preserve comments and manual ports, and never replace malformed YAML", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-yaml-"));
    try {
        const file = path.join(home, "config.yaml");
        fs.writeFileSync(file, "# user comment\nmixed-port: 7891\nmode: direct\n");
        await updateYamlValueAsync({ fs, path, yaml, file, key: "mode", value: "rule" });
        const data = fs.readFileSync(file, "utf8");
        assert.match(data, /# user comment/);
        assert.equal(yaml.parse(data)["mixed-port"], 7891);
        fs.writeFileSync(file, "[broken");
        await assert.rejects(updateYamlValueAsync({ fs, path, yaml, file, key: "mode", value: "rule" }));
        assert.equal(fs.readFileSync(file, "utf8"), "[broken");
    } finally {
        fs.rmSync(home, { recursive: true, force: true });
    }
});

test("JSON preferences handle missing/corrupt entries without logging their contents", () => {
    const values = new Map();
    const cache = createJsonCache({
        getItem: (key) => values.get(key) ?? null,
        setItem: (key, value) => values.set(key, value)
    });
    assert.equal(cache.get("missing"), null);
    values.set("bad", "broken");
    assert.equal(cache.get("bad"), undefined);
    cache.put("setting", { enabled: false });
    assert.deepEqual(cache.get("setting"), { enabled: false });
});

test("invalid settings document shapes fall back to defaults", async () => {
    for (const source of ["null", "3", "- item", "[broken"]) {
        const repo = createSettingsRepository({ fs: { promises: { readFile: async () => source } }, path, yaml });
        const settings = await repo.loadAsync("temporary");
        assert.equal(settings.proxyCore, "mihomo");
        assert.equal(settings.randomControllerPort, true);
        assert.equal(settings[0], undefined);
    }
});
