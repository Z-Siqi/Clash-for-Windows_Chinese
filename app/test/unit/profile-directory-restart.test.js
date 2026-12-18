"use strict";

const { homeWorkflow } = require("../fixtures/home-workflow");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
    os = require("node:os"),
    path = require("node:path");
const yaml = require("../../main/node_modules/yaml");
const { createOperationActivity } = require("../../main/src/shared/core/native/operation-activity");
const { createProfileDirectoryClient } = require("../../main/src/renderer/core/native/profile-directory-client");
const { createProfileDirectoryRestart } = require("../../main/src/main/features/settings/profile-directory-restart");
const { createSettingsRepository } = require("../../main/src/shared/features/settings/settings-repository");
const { createSettingsPageOptions } = require("../../main/src/renderer/features/settings/page-options");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");

test("failed relaunch restores the exact settings file and releases the write barrier", async (t) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-directory-restart-"));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const file = path.join(home, "cfw-settings.yaml"),
        original = "# retained comment\nproxyCore: clash\nprofilePath: ''\n";
    fs.writeFileSync(file, original);
    const activity = createOperationActivity(),
        settings = createSettingsRepository({ fs, path, yaml });
    const restart = createProfileDirectoryRestart({
        activity,
        settings,
        fs,
        path,
        app: {
            relaunch() {
                throw new Error("launch failed");
            }
        },
        uuid: () => "test-token",
        validateDirectory() {},
        stopWatchers() {}
    });
    const sender = {},
        prepared = await restart.prepare(sender, home, path.join(home, "new"));
    assert.equal(activity.isBusy(), true);
    await assert.rejects(() => restart.commit({}, prepared.token), /Invalid/);
    await assert.rejects(() => restart.commit(sender, prepared.token), /launch failed/);
    assert.equal(fs.readFileSync(file, "utf8"), original);
    assert.equal(activity.isBusy(), false);
    await assert.rejects(() => restart.commit(sender, prepared.token), /Invalid/);
});

test("renderer preparation also freezes queued callbacks and releases on cancellation or native rejection", async () => {
    const activity = createOperationActivity();
    let reject = false;
    const client = createProfileDirectoryClient({
        activity,
        getHome: () => "isolated",
        ipcRenderer: {
            async invoke(_channel, operation) {
                if (reject) return { ok: false, code: "CFW_PROFILE_ACTIVITY_BUSY" };
                return { ok: true, value: operation === "prepare" ? { token: "test" } : undefined };
            }
        }
    });
    await client.prepare("new");
    assert.throws(() => activity.begin(), /active/);
    await client.cancel("test");
    assert.equal(client.isBusy(), false);
    reject = true;
    await assert.rejects(client.prepare("new"), { code: "CFW_PROFILE_ACTIVITY_BUSY" });
    assert.equal(client.isBusy(), false);
});

test("a rejected atomic save releases preparation without attempting another failing write", async (t) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-directory-save-"));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const file = path.join(home, "cfw-settings.yaml");
    fs.writeFileSync(file, "profilePath: ''\n");
    const activity = createOperationActivity();
    let writes = 0;
    const guardedFs = Object.assign({}, fs, {
        promises: {
            ...fs.promises,
            async rename() {
                writes++;
                throw Object.assign(new Error("denied"), { code: "EACCES" });
            }
        }
    });
    const restart = createProfileDirectoryRestart({
        activity,
        settings: createSettingsRepository({ fs: guardedFs, path, yaml }),
        fs: guardedFs,
        path,
        app: {},
        uuid: () => "test",
        validateDirectory() {},
        stopWatchers() {}
    });
    const sender = {},
        prepared = await restart.prepare(sender, home, path.join(home, "new"));
    await assert.rejects(() => restart.commit(sender, prepared.token), { code: "EACCES" });
    assert.equal(writes, 1);
    assert.equal(activity.isBusy(), false);
    assert.equal(fs.readFileSync(file, "utf8"), "profilePath: ''\n");
});

test("a failed rollback keeps the old renderer blocked and returns a distinct recovery failure", async (t) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-directory-rollback-"));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const file = path.join(home, "cfw-settings.yaml");
    fs.writeFileSync(file, "profilePath: ''\n");
    const activity = createOperationActivity();
    let deny = false;
    const guardedFs = Object.assign({}, fs, {
        promises: {
            ...fs.promises,
            async rename(...args) {
                if (deny) throw new Error("denied");
                return fs.promises.rename(...args);
            }
        }
    });
    const restart = createProfileDirectoryRestart({
        activity,
        settings: createSettingsRepository({ fs: guardedFs, path, yaml }),
        fs: guardedFs,
        path,
        app: {
            relaunch() {
                deny = true;
                throw new Error("launch failed");
            }
        },
        uuid: () => "test",
        validateDirectory() {},
        stopWatchers() {}
    });
    const sender = {},
        prepared = await restart.prepare(sender, home, path.join(home, "new"));
    await assert.rejects(() => restart.commit(sender, prepared.token), {
        code: "CFW_PROFILE_DIRECTORY_ROLLBACK_FAILED"
    });
    const uncertain = fs.readFileSync(file);
    restart.abandon(sender);
    assert.equal(activity.isBusy(), true);
    await assert.rejects(restart.prepare(sender, home, path.join(home, "another")), {
        code: "CFW_PROFILE_ACTIVITY_BUSY"
    });
    assert.deepEqual(fs.readFileSync(file), uncertain);
    assert.deepEqual(fs.readdirSync(home), ["cfw-settings.yaml"]);
});

test("Settings flushes a draft before save and never publishes its directory into the old renderer", async () => {
    const calls = [],
        labels = createTranslator(1);
    const page = createSettingsPageOptions({
        Vuex: { mapState: () => ({}), mapGetters: () => ({}), mapMutations: () => ({}), mapActions: () => ({}) },
        isMacOS: () => false,
        isWindows: () => true,
        path,
        getLanguage: () => labels,
        showMessageBox: async () => ({ response: 1 }),
        profileDirectory: {
            isBusy: () => false,
            async prepare(directory) {
                calls.push(["prepare", directory]);
                return { token: "test" };
            },
            async commit() {
                calls.push(["commit"]);
            }
        }
    });
    const parent = {
        proxyBusy: false,
        serviceOperation: "",
        async runProxyOperation(_name, action) {
            return action();
        },
        async killClashCore() {
            calls.push(["core"]);
        },
        async killSpawned() {
            calls.push(["tap"]);
        },
        async resetDNS() {},
        async $setSystemProxy(enabled) {
            assert.equal(enabled, false);
            return true;
        }
    };
    const vm = {
        ...page.methods,
        ...homeWorkflow(parent),
        profilePathDraft: "partial",
        settings: { profilePath: "old" },
        confData: {},
        clashPath: "home",
        $refs: {
            profilePathInput: {
                handleBlur() {
                    vm.profilePathDraft = "new-directory";
                }
            }
        }
    };
    assert.equal(await vm.handleSaveProfilePath(), true);
    assert.equal(vm.settings.profilePath, "old");
    assert.equal(parent.serviceOperation, "restarting");
    assert.deepEqual(calls, [["prepare", "new-directory"], ["core"], ["tap"], ["commit"]]);
});

test("replacing a document while directory validation awaits cannot publish a restart token or leave writes frozen", async () => {
    let complete;
    const gate = new Promise((resolve) => {
        complete = resolve;
    });
    const activity = createOperationActivity(),
        sender = {};
    const restart = createProfileDirectoryRestart({
        activity,
        settings: { loadAsync: () => gate, saveAsync: async () => {} },
        fs,
        path,
        app: {},
        uuid: () => "token",
        validateDirectory() {
            assert.fail("retired preparation cannot validate directories");
        },
        stopWatchers() {}
    });
    const preparing = restart.prepare(sender, "fixture", "new");
    assert.equal(activity.isBusy(), true);
    restart.abandon(sender);
    complete({});
    await assert.rejects(preparing, /document was replaced/);
    assert.equal(activity.isBusy(), false);
    await assert.rejects(restart.commit(sender, "token"), /Invalid/);
});
