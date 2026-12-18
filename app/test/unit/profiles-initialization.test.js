"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
    os = require("node:os"),
    path = require("node:path");
const yaml = require("../../main/node_modules/yaml");
const {
    ProfilesRepository,
    createProfilesRepository
} = require("../../main/src/shared/features/profiles/profiles-repository");

function fixture(t, fileSystem = fs) {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-initial-profiles-"));
    t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    return { folder, repo: createProfilesRepository({ fs: fileSystem, path, yaml }) };
}
function ioError(code) {
    return Object.assign(Error("private diagnostic must never escape"), { code });
}

test("fresh and previously empty lists receive one selected local default before startup apply", async (t) => {
    for (const existing of [false, true]) {
        const { folder, repo } = fixture(t);
        assert.ok(repo instanceof ProfilesRepository);
        if (existing) await repo.initialize(folder);
        const source = "# preserved source\nmixed-port: 7894\nrules: ['MATCH,DIRECT']\n";
        await repo.initialize(folder, () => source);
        const list = await repo.loadAsync(folder);
        assert.equal(list.index, 0);
        assert.equal(list.files.length, 1);
        assert.deepEqual(
            { ...list.files[0], time: "generated" },
            { name: "config.yaml", url: "", time: "generated", selected: [] }
        );
        assert.equal(fs.readFileSync(path.join(folder, list.files[0].time), "utf8"), source);
        await repo.initialize(folder, () => assert.fail("existing profiles must not be copied again"));
        assert.deepEqual(await repo.loadAsync(folder), list);
    }
});

test("startup preserves legacy metadata, order, bytes and explicitly absent selection", async (t) => {
    const { folder, repo } = fixture(t);
    await repo.initialize(folder);
    const files = [
        {
            name: "first",
            time: "1.yml",
            url: "https://example.invalid/profile",
            selected: [{ name: "group", now: "node" }],
            headers: "custom"
        },
        { name: "second", time: "2.yml" }
    ];
    for (const index of [-1, 1]) {
        await repo.saveAsync(folder, { files, index, custom: { preserve: true } });
        const before = fs.readFileSync(path.join(folder, "list.yml"), "utf8");
        await repo.initialize(folder, () => assert.fail("existing lists do not need a default source"));
        assert.equal(fs.readFileSync(path.join(folder, "list.yml"), "utf8"), before);
        assert.deepEqual(await repo.loadAsync(folder), { files, index, custom: { preserve: true } });
    }
});

test("default creation never overwrites a generated filename that already exists", async (t) => {
    let collision;
    const fileSystem = {
        ...fs,
        promises: {
            ...fs.promises,
            async open(file, ...args) {
                if (!collision && /^\d+\.yml$/.test(path.basename(file))) {
                    collision = file;
                    fs.writeFileSync(file, "preserved orphan", { flag: "wx" });
                }
                return fs.promises.open(file, ...args);
            }
        }
    };
    const { folder, repo } = fixture(t, fileSystem);
    await repo.initialize(folder, () => "rules: []\n");
    const list = await repo.loadAsync(folder);
    assert.equal(fs.readFileSync(collision, "utf8"), "preserved orphan");
    assert.notEqual(path.join(folder, list.files[0].time), collision);
    assert.equal(fs.readFileSync(path.join(folder, list.files[0].time), "utf8"), "rules: []\n");
});

test("failed default-list persistence preserves the old list and removes only the new profile for retry", async (t) => {
    const { folder, repo } = fixture(t);
    await repo.initialize(folder);
    const before = fs.readFileSync(path.join(folder, "list.yml"));
    const failing = createProfilesRepository({
        fs: {
            ...fs,
            promises: {
                ...fs.promises,
                async rename(from, to) {
                    if (path.basename(to) === "list.yml") throw ioError("EPERM");
                    return fs.promises.rename(from, to);
                }
            }
        },
        path,
        yaml
    });
    await assert.rejects(() => failing.initialize(folder, () => "rules: []\n"), {
        code: "CFW_PROFILES_WRITE_PERMISSION"
    });
    assert.deepEqual(fs.readFileSync(path.join(folder, "list.yml")), before);
    assert.deepEqual(fs.readdirSync(folder).sort(), [".list.yml.valid", "list.yml"]);
    await repo.initialize(folder, () => "rules: []\n");
    assert.equal((await repo.loadAsync(folder)).index, 0);
});

for (const [name, source] of Object.entries({
    zero: Buffer.alloc(2752),
    truncated: "files: [",
    syntax: "files:\n  - a\n bad: [",
    null: "null\n",
    array: "[]",
    scalar: "3",
    outOfRange: "files: []\nindex: 0",
    negative: "files: []\nindex: -2",
    missingIndex: "files: []",
    traversal: "files: [{time: '../other.yml'}]\nindex: 0",
    reserved: "files: [{time: list.yml}]\nindex: 0",
    duplicate: "files: [{time: '1.yml'}, {time: '1.yml'}]\nindex: 0",
    fractional: "files: []\nindex: 0.5"
})) {
    test(`recover ${name} without losing files, inventing metadata or choosing an active profile`, async (t) => {
        const { folder, repo } = fixture(t);
        const original = Buffer.isBuffer(source) ? source : Buffer.from(source);
        fs.writeFileSync(path.join(folder, "list.yml"), original);
        fs.writeFileSync(path.join(folder, "1.yml"), "rules: ['MATCH,DIRECT']\n");
        fs.writeFileSync(path.join(folder, "2.yaml"), "proxies: []\n");
        fs.writeFileSync(path.join(folder, "3.yml"), "[broken");
        fs.writeFileSync(path.join(folder, "1.base.yml"), "rules: []");
        fs.writeFileSync(path.join(folder, "1.change.yml"), "rules: []");
        const recovered = await repo.initialize(folder, () => assert.fail("recovery must not choose base as active"));
        assert.equal(recovered.index, -1);
        assert.equal(recovered.recovery.source, "local");
        assert.deepEqual(
            recovered.files.map((profile) => profile.time),
            ["1.yml", "2.yaml"]
        );
        assert.ok(
            recovered.files.every(
                (profile) => profile.url === "" && profile.name === profile.time && profile.selected.length === 0
            )
        );
        assert.deepEqual(fs.readFileSync(path.join(folder, recovered.recovery.quarantine)), original);
        assert.equal(fs.readFileSync(path.join(folder, "3.yml"), "utf8"), "[broken");
        assert.equal(repo.canCleanup(recovered), false);
        const after = fs.readdirSync(folder);
        const next = createProfilesRepository({ fs, path, yaml });
        assert.deepEqual(
            await next.initialize(folder, () => assert.fail("second startup must preserve recovery")),
            recovered
        );
        assert.deepEqual(fs.readdirSync(folder), after);
        assert.equal(fs.readFileSync(path.join(folder, "1.base.yml"), "utf8"), "rules: []");
    });
}

test("a missing index reconstructs existing local mappings without deleting or auto-selecting them", async (t) => {
    const { folder, repo } = fixture(t);
    fs.writeFileSync(path.join(folder, "orphan.yml"), "rules: []");
    const list = await repo.initialize(folder, () => assert.fail("not a fresh installation"));
    assert.equal(list.index, -1);
    assert.equal(list.recovery.reason, "missing");
    assert.equal(list.files[0].time, "orphan.yml");
});

test("a validated protected backup restores metadata and active selection before local reconstruction", async (t) => {
    const { folder, repo } = fixture(t);
    await repo.initialize(folder);
    const saved = {
        files: [
            {
                name: "preserved",
                time: "1.yml",
                url: "https://example.invalid/profile",
                selected: [{ name: "group", now: "node" }]
            }
        ],
        index: 0,
        custom: 42
    };
    await repo.saveAsync(folder, saved);
    await repo.saveAsync(folder, { ...saved, custom: 43 });
    const backup = fs.readFileSync(path.join(folder, ".list.yml.valid"));
    fs.writeFileSync(path.join(folder, "list.yml"), Buffer.alloc(10));
    const recovered = await repo.initialize(folder);
    assert.deepEqual({ ...recovered, recovery: undefined }, { ...saved, recovery: undefined });
    assert.equal(recovered.recovery.source, "backup");
    assert.deepEqual(fs.readFileSync(path.join(folder, ".list.yml.valid")), backup);
});

test("unreadable index, quarantine failure and replacement failure preserve original data and fail with safe codes", async (t) => {
    for (const stage of ["read", "quarantine", "replace"]) {
        const { folder } = fixture(t);
        const bytes = Buffer.from([0, 255, 1, 0]);
        fs.writeFileSync(path.join(folder, "list.yml"), bytes);
        fs.writeFileSync(path.join(folder, "1.yml"), "rules: []");
        const fileSystem = {
            ...fs,
            promises: {
                ...fs.promises,
                async readFile(file, ...args) {
                    if (stage === "read" && path.basename(file) === "list.yml") throw ioError("EACCES");
                    return fs.promises.readFile(file, ...args);
                },
                async open(file, ...args) {
                    if (stage === "quarantine" && path.basename(file).startsWith("list.corrupt"))
                        throw ioError("EPERM");
                    return fs.promises.open(file, ...args);
                },
                async rename(from, to) {
                    if (stage === "replace" && path.basename(to) === "list.yml") throw ioError("EPERM");
                    return fs.promises.rename(from, to);
                }
            }
        };
        const repo = createProfilesRepository({ fs: fileSystem, path, yaml });
        await assert.rejects(
            () => repo.initialize(folder),
            (error) => {
                assert.match(error.code, /CFW_PROFILES_(READ|WRITE)_PERMISSION/);
                assert.doesNotMatch(error.message, /private/);
                return true;
            }
        );
        assert.deepEqual(fs.readFileSync(path.join(folder, "list.yml")), bytes);
        assert.equal(fs.readFileSync(path.join(folder, "1.yml"), "utf8"), "rules: []");
        assert.ok(!fs.readdirSync(folder).some((name) => name.endsWith(".tmp")));
        const next = createProfilesRepository({ fs, path, yaml });
        assert.equal((await next.initialize(folder)).files[0].time, "1.yml");
    }
});

test("failed index save keeps last valid live and backup data and permits recovery on the next startup", async (t) => {
    const { folder, repo } = fixture(t);
    await repo.initialize(folder);
    const saved = { files: [{ time: "1.yml", selected: [] }], index: 0 };
    await repo.saveAsync(folder, saved);
    const failing = createProfilesRepository({
        fs: {
            ...fs,
            promises: {
                ...fs.promises,
                async rename(from, to) {
                    if (path.basename(to) === "list.yml") throw ioError("EPERM");
                    return fs.promises.rename(from, to);
                }
            }
        },
        path,
        yaml
    });
    await assert.rejects(() => failing.saveAsync(folder, { files: [], index: -1 }), {
        code: "CFW_PROFILES_WRITE_PERMISSION"
    });
    assert.deepEqual(await repo.loadAsync(folder), saved);
    fs.writeFileSync(path.join(folder, "list.yml"), "null");
    const restored = await repo.initialize(folder);
    assert.equal(restored.recovery.source, "backup");
    assert.equal(restored.index, 0);
    assert.deepEqual(restored.files, saved.files);
});

test("recovery ignores interrupted temporary files", async (t) => {
    const { folder, repo } = fixture(t);
    fs.writeFileSync(path.join(folder, "list.yml"), "null");
    fs.writeFileSync(path.join(folder, ".list.yml.123.tmp"), "incomplete");
    assert.equal((await repo.initialize(folder)).files.length, 0);
    assert.equal(fs.readFileSync(path.join(folder, ".list.yml.123.tmp"), "utf8"), "incomplete");
});

test("missing indexes with only invalid local files remain in recovery and cannot initialize a guessed active default", async (t) => {
    const { folder, repo } = fixture(t);
    fs.writeFileSync(path.join(folder, "1.yml"), "[broken");
    const list = await repo.initialize(folder, () => assert.fail("existing files require review"));
    assert.equal(list.index, -1);
    assert.equal(list.recovery.reason, "missing");
    assert.equal(repo.canCleanup(list), false);
    assert.equal(fs.readFileSync(path.join(folder, "1.yml"), "utf8"), "[broken");
});

test("unreadable protected backup does not overwrite a corrupt live index", async (t) => {
    const { folder } = fixture(t);
    fs.writeFileSync(path.join(folder, "list.yml"), "null");
    const fileSystem = {
        ...fs,
        promises: {
            ...fs.promises,
            async lstat(file) {
                if (path.basename(file) === ".list.yml.valid") throw ioError("EACCES");
                return fs.promises.lstat(file);
            }
        }
    };
    const repo = createProfilesRepository({ fs: fileSystem, path, yaml });
    await assert.rejects(() => repo.initialize(folder), { code: "CFW_PROFILES_READ_PERMISSION" });
    assert.deepEqual(fs.readdirSync(folder), ["list.yml"]);
    assert.equal(fs.readFileSync(path.join(folder, "list.yml"), "utf8"), "null");
});

test("index saves flush both backup and replacement before rename, and a flush failure preserves the live index", async (t) => {
    const { folder, repo } = fixture(t);
    await repo.initialize(folder);
    let flushed = false,
        renames = 0;
    const checked = createProfilesRepository({
        fs: {
            ...fs,
            promises: {
                ...fs.promises,
                async open(file, ...args) {
                    const handle = await fs.promises.open(file, ...args);
                    if (args[0] !== "wx") return handle;
                    return {
                        stat: (...args) => handle.stat(...args),
                        writeFile: (...values) => handle.writeFile(...values),
                        async sync() {
                            await handle.sync();
                            flushed = true;
                        },
                        close: () => handle.close()
                    };
                },
                async rename(from, to) {
                    assert.equal(flushed, true);
                    flushed = false;
                    renames++;
                    return fs.promises.rename(from, to);
                }
            }
        },
        path,
        yaml
    });
    await checked.saveAsync(folder, { files: [{ time: "1.yml" }], index: 0 });
    assert.equal(renames, 2);
    const before = fs.readFileSync(path.join(folder, "list.yml"));
    const failing = createProfilesRepository({
        fs: {
            ...fs,
            promises: {
                ...fs.promises,
                async open(file, ...args) {
                    const handle = await fs.promises.open(file, ...args);
                    if (args[0] !== "wx") return handle;
                    return {
                        stat: (...args) => handle.stat(...args),
                        writeFile: (...values) => handle.writeFile(...values),
                        async sync() {
                            throw ioError("EIO");
                        },
                        close: () => handle.close()
                    };
                }
            }
        },
        path,
        yaml
    });
    await assert.rejects(() => failing.saveAsync(folder, { files: [], index: -1 }), { code: "CFW_PROFILES_WRITE_IO" });
    assert.deepEqual(fs.readFileSync(path.join(folder, "list.yml")), before);
    assert.ok(!fs.readdirSync(folder).some((name) => name.endsWith(".tmp")));
});

test("recovery refuses a protected backup symlink without following or replacing it", async (t) => {
    const { folder, repo } = fixture(t);
    fs.writeFileSync(path.join(folder, "list.yml"), "null");
    const target = path.join(folder, "private-index");
    fs.writeFileSync(target, "files: []\nindex: -1");
    try {
        fs.symlinkSync(target, path.join(folder, ".list.yml.valid"));
    } catch (error) {
        if (["EPERM", "EACCES"].includes(error.code)) {
            t.skip("File symlinks unavailable on this host");
            return;
        }
        throw error;
    }
    await assert.rejects(() => repo.initialize(folder), { code: "CFW_PROFILES_READ_UNSAFE" });
    assert.equal(fs.readFileSync(path.join(folder, "list.yml"), "utf8"), "null");
    assert.equal(fs.readFileSync(target, "utf8"), "files: []\nindex: -1");
});

test("async orphan cleanup excludes concurrent index saves until removal settles", async (t) => {
    const { folder, repo } = fixture(t);
    await repo.initialize(folder);
    let release, entered;
    const begun = new Promise((resolve) => {
        entered = resolve;
    });
    const gate = new Promise((resolve) => {
        release = resolve;
    });
    const cleanup = repo.cleanup(folder, async () => {
        entered();
        await gate;
        return 1;
    });
    await begun;
    const saving = repo.saveAsync(folder, { files: [{ time: "1.yml" }], index: 0 });
    let saved = false;
    saving.then(() => {
        saved = true;
    });
    const initialization = repo.initialize(folder);
    assert.equal(saved, false);
    release();
    assert.equal(await cleanup, 1);
    await saving;
    await initialization;
    await repo.saveAsync(folder, { files: [], index: -1 });
});

test("async profile initialization, persistence and removal never call synchronous filesystem APIs", async (t) => {
    const { folder, repo } = fixture(t, { promises: fs.promises });
    const created = await repo.initialize(folder, async () => "rules: []\n");
    const time = created.files[0].time;
    await repo.saveAsync(folder, { ...created, files: [{ ...created.files[0], name: "confirmed" }] });
    assert.equal((await repo.loadAsync(folder)).files[0].name, "confirmed");
    assert.deepEqual(await repo.removeAsync(folder, time), { files: [], index: -1 });
    await assert.rejects(fs.promises.stat(path.join(folder, time)), { code: "ENOENT" });
    assert.deepEqual(await repo.initialize(folder), { files: [], index: -1 });
});

test("a failed flush after index replacement preserves the referenced default profile", async (t) => {
    const { folder, repo } = fixture(t);
    await repo.initialize(folder);
    const failing = createProfilesRepository({
        fs: {
            ...fs,
            promises: {
                ...fs.promises,
                async rename(from, to) {
                    await fs.promises.rename(from, to);
                    if (path.basename(to) === "list.yml") throw ioError("EIO");
                }
            }
        },
        path,
        yaml
    });
    await assert.rejects(() => failing.initialize(folder, () => "rules: []\n"));
    const list = await repo.loadAsync(folder);
    assert.equal(list.index, 0);
    assert.equal(fs.readFileSync(path.join(folder, list.files[0].time), "utf8"), "rules: []\n");
});

test("failed default initialization preserves a profile replaced by another writer", async (t) => {
    const { folder, repo } = fixture(t);
    await repo.initialize(folder);
    let replaced;
    const failing = createProfilesRepository({
        fs: {
            ...fs,
            promises: {
                ...fs.promises,
                async rename(from, to) {
                    if (path.basename(to) === ".list.yml.valid") {
                        const name = (await fs.promises.readdir(folder)).find((entry) => /^\d+\.yml$/.test(entry));
                        if (name) {
                            replaced = path.join(folder, name);
                            await fs.promises.rename(replaced, replaced + ".original");
                            await fs.promises.writeFile(replaced, "replacement");
                            throw ioError("EIO");
                        }
                    }
                    return fs.promises.rename(from, to);
                }
            }
        },
        path,
        yaml
    });
    await assert.rejects(failing.initialize(folder, () => "rules: []\n"));
    assert.equal(await fs.promises.readFile(replaced, "utf8"), "replacement");
    assert.deepEqual(await repo.loadAsync(folder), { files: [], index: -1 });
});

test("download cleanup protects the backup index and fails closed when it is unreadable", async (t) => {
    const { folder, repo } = fixture(t);
    fs.writeFileSync(path.join(folder, "list.yml"), yaml.stringify({ files: [], index: -1 }));
    const backup = path.join(folder, ".list.yml.valid");
    fs.writeFileSync(backup, yaml.stringify({ files: [{ time: "retained.yml" }], index: 0 }));
    await repo.cleanup(folder, async (list) => {
        assert.deepEqual(list.files, [{ time: "retained.yml" }]);
        return 0;
    });
    fs.writeFileSync(backup, "[broken");
    assert.equal(await repo.cleanup(folder, async () => assert.fail("ambiguous backup")), 0);
});
