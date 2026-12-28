"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const yaml = require("../../main/node_modules/yaml");
const { createProfilesRepository } = require("../../main/src/shared/features/profiles/profiles-repository");
const { ProfilesRepositoryService } = require("../../main/src/main/features/profiles/profiles-repository-service");
const { ProfilesRepositoryClient } = require("../../main/src/renderer/core/native/repository-client");
const {
    ProfilesStateController
} = require("../../main/src/renderer/features/application-state/profiles-state-controller");
const {
    ProfileStateTransitions
} = require("../../main/src/renderer/features/application-state/profile-state-transitions");
if (!globalThis.crypto) globalThis.crypto = require("node:crypto").webcrypto;

test("selecting a profile never replaces a list changed after the initial read or while flushing its replacement", async (t) => {
    const fs = require("node:fs");
    const folder = await fs.promises.mkdtemp(path.join(require("node:os").tmpdir(), "cfw-select-"));
    t.after(() => fs.promises.rm(folder, { recursive: true, force: true }));
    const index = path.join(folder, "list.yml");
    await fs.promises.writeFile(path.join(folder, "one.yml"), "{}");
    await fs.promises.writeFile(path.join(folder, "two.yml"), "{}");
    const before = { index: 0, files: [{ time: "one.yml" }, { time: "two.yml" }] };
    const changed = { ...before, files: [{ time: "one.yml", name: "other edit" }, { time: "two.yml" }] };
    const edit = () => fs.promises.writeFile(index, yaml.stringify(changed));
    for (const stage of ["queued", "flushing", "unchanged"]) {
        await fs.promises.writeFile(index, yaml.stringify(before));
        const promises = {
            ...fs.promises,
            async open(file, ...args) {
                const handle = await fs.promises.open(file, ...args);
                if (stage === "flushing" && path.basename(file).startsWith(".list.yml.")) await edit();
                return handle;
            }
        };
        const profiles = createProfilesRepository({ fs: { promises }, path, yaml });
        const sender = { mainFrame: {} };
        const service = new ProfilesRepositoryService({
            getMainWindow: () => ({ webContents: sender }),
            profiles,
            directories: { home: async () => folder, profiles: async () => folder },
            onMutationAccepted() {}
        });
        const repository = new ProfilesRepositoryClient({
            getHome: () => folder,
            ipcRenderer: {
                async invoke(_channel, operation, request) {
                    if (stage === "queued" && operation === "save") await edit();
                    const value = await service.execute({ sender, senderFrame: sender.mainFrame }, operation, request);
                    return { ok: true, value };
                }
            }
        });
        const controller = new ProfilesStateController({ repository });
        const state = { profilesPath: folder, profiles: structuredClone(before) };
        const context = {
            state,
            commit: (name, payload) => {
                if (name === "SET_PROFILE_SELECTION_UNCONFIRMED") state.profileSelectionUnconfirmed = payload;
                else state.profiles = payload.profiles;
            }
        };
        const saving = controller.run(context, "CHANGE_PROFILES_INDEX", { time: "two.yml" });
        if (stage === "unchanged") assert.equal(await saving, true);
        else await assert.rejects(saving, { code: "CFW_PROFILE_SELECTION_UNKNOWN" });
        assert.deepEqual(await profiles.loadAsync(folder), stage === "unchanged" ? { ...before, index: 1 } : changed);
        assert.equal(state.profiles.index, stage === "unchanged" ? 1 : 0);
        assert.equal(!!state.profileSelectionUnconfirmed, stage !== "unchanged");
        const mutations = new ProfileStateTransitions().bindings();
        const preferences = new ProfilesStateController({
            repository,
            reduce: (name, next, payload) => mutations[name](next, payload)
        });
        for (const patch of [{ mode: "global" }, { selected: [{ name: "Group", now: "DIRECT" }] }]) {
            state.profiles = structuredClone(before);
            await fs.promises.writeFile(index, yaml.stringify(before));
            const write = preferences.run(context, "PATCH_PROFILE", { time: "one.yml", patch, current: () => true });
            if (stage === "unchanged") assert.equal(await write, true);
            else await assert.rejects(write);
            const expected = structuredClone(before);
            if (stage === "unchanged") Object.assign(expected.files[0], patch);
            assert.deepEqual(state.profiles, expected);
            assert.deepEqual(await profiles.loadAsync(folder), stage === "unchanged" ? expected : changed);
        }
    }
});

test("a profile removed or edited while the new list flushes cannot silently become the saved selection", async (t) => {
    const fs = require("node:fs");
    const folder = await fs.promises.mkdtemp(path.join(require("node:os").tmpdir(), "cfw-target-"));
    t.after(() => fs.promises.rm(folder, { recursive: true, force: true }));
    const before = { index: 0, files: [{ time: "a.yml" }, { time: "b.yml" }] };
    const target = path.join(folder, "b.yml");
    await fs.promises.writeFile(path.join(folder, "a.yml"), "{}");
    for (const change of ["remove", "replace"]) {
        await fs.promises.writeFile(path.join(folder, "list.yml"), yaml.stringify(before));
        await fs.promises.writeFile(target, "{}");
        const promises = {
            ...fs.promises,
            async open(file, ...args) {
                const handle = await fs.promises.open(file, ...args);
                if (path.basename(file).startsWith(".list.yml.")) {
                    if (change === "remove") await fs.promises.unlink(target);
                    else await fs.promises.writeFile(target, "mode: global");
                }
                return handle;
            }
        };
        const repository = createProfilesRepository({ fs: { promises }, path, yaml });
        await assert.rejects(repository.saveAsync(folder, { ...before, index: 1 }, { index: 0 }));
        assert.deepEqual(await repository.loadAsync(folder), before);
        assert.deepEqual(yaml.parse(await fs.promises.readFile(path.join(folder, ".list.yml.valid"), "utf8")), before);
        if (change === "replace") assert.equal(await fs.promises.readFile(target, "utf8"), "mode: global");
        else assert.equal(fs.existsSync(target), false);
    }
});

test("a checked subscription save uses only the named file even without a selected startup profile", async (t) => {
    const fs = require("node:fs");
    const folder = await fs.promises.mkdtemp(path.join(require("node:os").tmpdir(), "cfw-usage-"));
    t.after(() => fs.promises.rm(folder, { recursive: true, force: true }));
    const repository = createProfilesRepository({ fs, path, yaml });
    const previous = { index: -1, files: [{ time: "a.yml" }, { time: "b.yml" }] };
    const next = { index: -1, files: [previous.files[0], { ...previous.files[1], homeWeb: "updated" }] };
    const body = "mode: direct\n";
    await fs.promises.writeFile(path.join(folder, "b.yml"), body);
    await repository.saveAsync(folder, previous);
    const check = {
        index: -1,
        downloadTime: "b.yml",
        entry: previous.files[1],
        sourceDigest: require("node:crypto").createHash("sha256").update(body).digest("hex")
    };
    for (const mismatch of [
        { sourceDigest: undefined },
        { sourceDigest: "2".repeat(64) },
        { downloadTime: "../b.yml" },
        { downloadTime: "a.yml" },
        { entry: previous.files[0] },
        { index: 0 }
    ]) {
        await assert.rejects(repository.saveAsync(folder, next, { ...check, ...mismatch }));
        assert.deepEqual(await repository.loadAsync(folder), previous);
    }
    await repository.saveAsync(folder, next, check);
    assert.deepEqual(await repository.loadAsync(folder), next);
});

test("profile index replacement waits for an already-open snapshot reader instead of reporting Windows permission failure", async () => {
    const folder = path.resolve("virtual-profile-repository");
    const index = path.join(folder, "list.yml");
    const files = new Map([[index, "files: [{time: one.yml}]\nindex: -1\n"]]);
    let releaseRead, entered;
    const blocked = new Promise((resolve) => {
        releaseRead = resolve;
    });
    const reading = new Promise((resolve) => {
        entered = resolve;
    });
    let held = false,
        firstRead = true;
    const missing = () => Object.assign(Error("Virtual file missing"), { code: "ENOENT" });
    const stat = (file) => {
        if (!files.has(file)) throw missing();
        return {
            dev: 1n,
            ino: file === index ? 1n : 2n,
            isFile: () => true,
            isSymbolicLink: () => false,
            size: files.get(file).length
        };
    };
    const fileSystem = {
        lstatSync: stat,
        promises: {
            lstat: async (file) => stat(file),
            async readFile(file) {
                if (firstRead && file === index) {
                    firstRead = false;
                    held = true;
                    entered();
                    await blocked;
                    held = false;
                }
                return files.get(file);
            },
            async open(file, flags) {
                if (flags === "wx") files.set(file, "");
                return {
                    stat: async () => stat(file),
                    writeFile: async (content) => {
                        files.set(file, content);
                    },
                    sync: async () => {},
                    close: async () => {}
                };
            },
            async rename(from, to) {
                if (to === index && held)
                    throw Object.assign(Error("Windows reader owns the old directory entry"), { code: "EPERM" });
                files.set(to, files.get(from));
                files.delete(from);
            },
            async unlink(file) {
                if (!files.delete(file)) throw missing();
            }
        }
    };
    const repository = createProfilesRepository({ fs: fileSystem, path, yaml });
    const snapshot = repository.loadAsync(folder);
    await reading;
    let finished = false;
    const saving = repository.saveAsync(folder, { files: [{ time: "one.yml" }], index: 0 }).then(
        () => {
            finished = true;
            return true;
        },
        (error) => {
            finished = true;
            return error;
        }
    );
    await new Promise((resolve) => setImmediate(resolve));
    const wroteWhileReading = finished;
    releaseRead();
    assert.equal((await snapshot).index, -1);
    const result = await saving;
    assert.equal(wroteWhileReading, false, "an open index reader retains ordering before the replacement");
    assert.equal(result, true);
    assert.equal(yaml.parse(files.get(index)).index, 0);
    assert.equal(yaml.parse(files.get(path.join(folder, ".list.yml.valid"))).index, -1);
});
