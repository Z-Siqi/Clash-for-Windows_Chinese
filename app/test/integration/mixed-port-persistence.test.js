"use strict";

const { mountView } = require("../fixtures/mount-view");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { reactive, nextTick } = require("vue");
const yaml = require("../../main/node_modules/yaml");
const { homePage } = require("../fixtures/home-page");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { createCoreConfigRepository } = require("../../main/src/shared/features/settings/core-config-repository");
const { CoreConfigurationService } = require("../../main/src/main/features/clash-core/core-configuration-service");
const { RepositoryDirectories } = require("../../main/src/main/core/storage/repository-directories");
const { assertIpcMessage } = require("../../main/src/shared/core/ipc/contracts");
const { createCoreConfigClient } = require("../../main/src/renderer/core/native/core-config-client");
const { createHomeWorkflowCapabilities } = require("../../main/src/renderer/features/home/workflow-capabilities");
const { createGeneralPageOptions } = require("../../main/src/renderer/features/clash-core/general-page-options");
const { homeWorkflow } = require("../fixtures/home-workflow");
const { createSettingsRepository } = require("../../main/src/shared/features/settings/settings-repository");
const { createSettingsProxy } = require("../../main/src/renderer/features/settings/settings-proxy");
const {
    SettingsStateController
} = require("../../main/src/renderer/features/application-state/settings-state-controller");

test("manual port confirmation covers both startup files and never overwrites a changed value on recovery", async (t) => {
    for (const screen of ["general", "recovery"])
        for (const fault of [
            "lost",
            "fixed",
            "denied",
            "external",
            "unreadable",
            "preference-lost",
            "preference-denied",
            "preference-unreadable",
            "preference-external",
            "rollback-lost",
            "rollback-denied",
            "initial-read",
            "previous-disk",
            "edit-gap",
            "rollback-gap",
            "missing",
            "zero",
            "quoted",
            "same",
            "listener-changed"
        ])
            await t.test(screen + " " + fault, async (t) => {
                const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-manual-port-"));
                t.after(() => fs.rmSync(home, { force: true, recursive: true }));
                const file = path.join(home, "config.yaml");
                const initial = { "previous-disk": "21212", missing: null, zero: "0", quoted: "'7890'", same: "24001" };
                const entry = Object.hasOwn(initial, fault) ? initial[fault] : "7890";
                fs.writeFileSync(file, "# retain\nallow-lan: false\n" + (entry ? "mixed-port: " + entry + "\n" : ""));
                const config = createCoreConfigRepository({ fs, path, yaml });
                const owner = Object.assign(new EventEmitter(), { isDestroyed: () => false, mainFrame: {} });
                const service = new CoreConfigurationService({
                    getMainWindow: () => ({ webContents: owner }),
                    directories: new RepositoryDirectories({
                        fs,
                        path,
                        platform: process.platform,
                        allowedHomes: [home]
                    }),
                    createConfig: () => config
                });
                const client = createCoreConfigClient({
                    ipcRenderer: {
                        async invoke(channel, operation, payload) {
                            assertIpcMessage(channel, "invoke", [operation, payload]);
                            const value = await service.execute(
                                { sender: owner, senderFrame: owner.mainFrame },
                                operation,
                                payload
                            );
                            return { ok: true, value };
                        }
                    }
                });
                const settings = createSettingsRepository({ fs, path, yaml });
                const state = { clashPath: home, settings: { randomMixedPort: fault !== "fixed" } };
                await settings.saveAsync(home, state.settings);
                const recovery = screen === "recovery";
                const previous = recovery ? 0 : 7890;
                const locale = recovery ? "zh-CN" : "en-US";
                let actual = previous,
                    choices = 0,
                    preferenceWrites = 0;
                const patches = [],
                    writes = [],
                    notices = [],
                    publications = [];
                const preferences = new SettingsStateController({
                    clone: structuredClone,
                    repository: {
                        async saveAsync(directory, next) {
                            preferenceWrites++;
                            if (fault === "preference-external")
                                await config.updateValueAsync(directory, "mixed-port", 21212);
                            if (
                                [
                                    "preference-denied",
                                    "preference-external",
                                    "previous-disk",
                                    "rollback-gap",
                                    "rollback-denied",
                                    "rollback-lost"
                                ].includes(fault)
                            )
                                throw Error("private denied preference");
                            await settings.saveAsync(directory, next);
                            if (["preference-lost", "preference-unreadable"].includes(fault))
                                throw Error("private reply");
                        },
                        loadAsync: (directory) =>
                            fault === "preference-unreadable"
                                ? Promise.reject(Error("private read"))
                                : settings.loadAsync(directory)
                    }
                });
                const updateYaml = async (target, key, value, expected) => {
                    assert.equal(target, file);
                    assert.equal(key, "mixed-port");
                    writes.push(value);
                    if (fault === "listener-changed") actual = 31002;
                    if (
                        ["denied", "listener-changed"].includes(fault) ||
                        (fault === "rollback-denied" && value === 7890)
                    )
                        throw Error("private denied");
                    if (fault === "edit-gap" || (fault === "rollback-gap" && writes.length === 2))
                        await config.updateValueAsync(home, key, 21212);
                    await client.update(home, key, value, expected);
                    if (fault === "external") await config.updateValueAsync(home, key, 21212);
                    if (
                        ["lost", "fixed", "external", "unreadable"].includes(fault) ||
                        (fault === "rollback-lost" && value === 7890)
                    )
                        throw Error("private missing reply");
                };
                const load = async (directory) => {
                    assert.equal(directory, home);
                    if (fault === "initial-read" || (fault === "unreadable" && writes.length))
                        throw Error("private file read");
                    return client.load(directory);
                };
                const inputs = {
                    getLanguage: () => createTranslator(locale),
                    path,
                    keys: {},
                    cache: {},
                    checkMixedPort: async () => true,
                    coreConfigRepository: { load },
                    utilities: { updateYaml },
                    updateYaml,
                    readMixedPort: async (dir) => (await load(dir))["mixed-port"],
                    sleep: async () => {},
                    showMessageBox: async ({ type, message }) => {
                        if (type === "warning") return { response: ++choices === 1 ? 0 : 2 };
                        notices.push(message);
                        return { response: 0 };
                    },
                    notify: (_title, value) => notices.push(value)
                };
                const page = recovery ? homePage(inputs) : createGeneralPageOptions(inputs);
                const tapPorts = [];
                const tap = {
                    tun2socks: { pid: 9 },
                    rebindActiveTap: async (port) => tapPorts.push([port, actual, publications.at(-1)])
                };
                const model = {
                    ...page.methods,
                    ...(recovery ? tap : homeWorkflow({ ...tap, runProxyOperation: (_name, task) => task() })),
                    clashPath: home,
                    clashStatus: "connected",
                    clashMixedPort: previous,
                    port: previous,
                    coreRunRevision: 1,
                    confData: { "mixed-port": 7890 },
                    settings: state.settings,
                    $input: async () => ({ port: "24001" }),
                    $alert: async ({ content }) => notices.push(content),
                    setupComponent() {},
                    setConfData: ({ data }) => publications.push(data["mixed-port"]),
                    patchSettings: (payload) =>
                        preferences.run(
                            {
                                state,
                                commit(_name, { obj }) {
                                    model.settings = state.settings = obj;
                                }
                            },
                            "patch",
                            payload
                        ),
                    clashApi: {
                        async patchConfig(data) {
                            actual = data["mixed-port"];
                            patches.push(actual);
                            return { status: 204 };
                        },
                        async getConfig() {
                            return { status: 200, data: { "mixed-port": actual } };
                        }
                    }
                };
                const success = ["lost", "fixed", "preference-lost", "missing", "zero", "quoted", "same"].includes(
                    fault
                );
                if (recovery) await model.checkMixedPortConflict();
                else assert.equal(await model.handleEditMixedPort(), success);
                const changed = fault === "listener-changed";
                const unconfirmed = [
                    "initial-read",
                    "edit-gap",
                    "rollback-gap",
                    "unreadable",
                    "external",
                    "preference-unreadable",
                    "preference-external",
                    "rollback-denied"
                ].includes(fault);
                const restored = ["preference-denied", "rollback-lost"].includes(fault);
                assert.deepEqual(publications, success ? [24001] : []);
                assert.deepEqual(tapPorts, success ? [[24001, 24001, 24001]] : []);
                assert.deepEqual(patches, success || changed ? [24001] : [24001, previous]);
                assert.equal(actual, changed ? 31002 : success ? 24001 : previous);
                assert.equal(recovery ? model.clashMixedPort : model.port, actual);
                const priorAttempt = fault === "previous-disk" ? 21212 : 7890;
                assert.deepEqual(
                    writes,
                    fault === "initial-read"
                        ? []
                        : restored || ["rollback-denied", "previous-disk", "rollback-gap"].includes(fault)
                          ? [24001, priorAttempt]
                          : [24001]
                );
                assert.equal(
                    preferenceWrites,
                    ["external", "unreadable", "denied", "listener-changed", "initial-read", "edit-gap"].includes(fault)
                        ? 0
                        : 1
                );
                const diskPort = (await config.loadAsync(home))["mixed-port"];
                assert.equal(
                    diskPort,
                    ["external", "preference-external", "previous-disk", "edit-gap", "rollback-gap"].includes(fault)
                        ? 21212
                        : changed || fault === "denied" || fault === "initial-read" || restored
                          ? 7890
                          : 24001
                );
                assert.match(fs.readFileSync(file, "utf8"), /# retain/);
                assert.equal(
                    (await settings.loadAsync(home)).randomMixedPort,
                    !success && fault !== "preference-unreadable"
                );
                assert.equal(model.settings.randomMixedPort, !success);
                if (success) {
                    await preferences.flush();
                    assert.deepEqual(notices, recovery ? ["24001"] : []);
                } else {
                    const labels = createTranslator(locale);
                    assert.deepEqual(notices, [
                        changed
                            ? labels.mixedPortVerifyFailed()
                            : unconfirmed
                              ? labels.mixedPortFilesUnconfirmed()
                              : labels.mixedPortSaveFailed()
                    ]);
                    assert.doesNotMatch(notices[0], /private|config\.yaml/);
                    if (unconfirmed) assert.match(notices[0], recovery ? /重启.*系统代理/ : /restart.*system proxy/i);
                }
            });
});

test("a lost fixed-port reply cannot make later GUI edits undo separately saved preferences", async (t) => {
    for (const fault of ["confirmed", "reply-and-read-lost", "damaged", "older", "reload", "replace", "denied"])
        await t.test(fault, async (t) => {
            const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-fixed-settings-"));
            t.after(() => fs.rmSync(home, { recursive: true, force: true }));
            const repo = createSettingsRepository({ fs, path, yaml });
            const file = path.join(home, "cfw-settings.yaml");
            const starting = {
                theme: 0,
                proxyCore: "mihomo",
                nested: { mode: "initial" },
                ...(fault === "older" ? {} : { randomMixedPort: true })
            };
            await repo.saveAsync(home, starting);
            const state = { clashPath: home, settings: await repo.loadAsync(home) };
            const context = {
                state,
                commit(_key, { obj }) {
                    state.settings = obj;
                }
            };
            let writes = 0,
                reads = 0;
            const external = {
                ...starting,
                theme: 1,
                nested: { mode: "changed", entries: [1, 2] },
                allowRemoteProfileParsers: true,
                proxyCore: "clash"
            };
            const expected = fault === "older" ? undefined : fault === "denied";
            if (fault !== "older") external.randomMixedPort = expected;
            const owner = new SettingsStateController({
                clone: structuredClone,
                repository: {
                    async saveAsync(dir, next) {
                        writes++;
                        if (writes === 1) {
                            if (fault !== "denied" && fault !== "older") await repo.saveAsync(dir, next);
                            await repo.saveAsync(dir, external);
                            throw Error("private missing reply");
                        }
                        await repo.saveAsync(dir, next);
                    },
                    async loadAsync(...args) {
                        reads++;
                        if (reads === 1 && fault === "reply-and-read-lost") throw Error("private missing read");
                        return repo.loadAsync(...args);
                    }
                }
            });
            const patch = (obj) => owner.run(context, "patch", { obj });
            const fixed = patch({ randomMixedPort: false });
            if (["older", "denied", "reply-and-read-lost"].includes(fault))
                await assert.rejects(fixed, { code: "CFW_SETTINGS_PERSIST_FAILED" });
            else await fixed;
            assert.equal(state.settings.theme, 0);
            assert.equal(state.settings.allowRemoteProfileParsers, false);
            const failures = [];
            const gui = createSettingsProxy({
                getSettings: () => state.settings,
                cloneDeep: structuredClone,
                patchSettings: patch,
                onError: (error) => failures.push(error.code)
            });
            if (fault === "damaged") {
                fs.writeFileSync(file, "nested: [");
                gui.showNewVersionIcon = false;
                await assert.rejects(owner.flush(), { code: "CFW_SETTINGS_PERSIST_FAILED" });
                await new Promise(setImmediate);
                assert.deepEqual(failures, ["CFW_SETTINGS_PERSIST_FAILED"]);
                assert.equal(writes, 1);
                assert.equal(fs.readFileSync(file, "utf8"), "nested: [");
                assert.equal(state.settings.showNewVersionIcon, true);
                await assert.rejects(owner.run(context, "load"), { code: "CFW_SETTINGS_PERSIST_FAILED" });
                await repo.saveAsync(home, external);
            }
            if (fault === "replace") {
                await owner.run(context, "replace", { obj: { ...starting, theme: 3 } });
                await patch({ showNewVersionIcon: false });
                assert.equal((await repo.loadAsync(home)).theme, 3);
                assert.equal(reads, 1);
                return;
            }
            if (fault === "reload") await owner.run(context, "load");
            gui.showNewVersionIcon = false;
            await owner.flush();
            let saved = await repo.loadAsync(home);
            assert.equal(saved.theme, 1);
            assert.equal(saved.showNewVersionIcon, false);
            assert.equal(saved.randomMixedPort, expected);
            assert.deepEqual(saved.nested, external.nested);
            assert.equal(saved.proxyCore, "clash");
            assert.equal(saved.allowRemoteProfileParsers, true);
            assert.equal(state.settings.theme, fault === "reload" ? 1 : 0);
            assert.equal(state.settings.proxyCore, fault === "reload" ? "clash" : "mihomo");
            assert.equal(state.settings.allowRemoteProfileParsers, fault === "reload");
            if (fault === "reload") assert.equal(reads, 2);
            if (fault === "older" || fault === "denied") await patch({ randomMixedPort: false });
            await patch({ theme: 2 });
            saved = await repo.loadAsync(home);
            assert.equal(saved.randomMixedPort, false);
            assert.equal(saved.theme, 2);
            assert.equal(state.settings.theme, 2);
            assert.deepEqual(saved.nested, external.nested);
            await patch({ nested: { mode: "explicit" } });
            assert.deepEqual((await repo.loadAsync(home)).nested, { mode: "explicit" });
        });
});

test("manual port edits recheck the original document, file and owner after writing their temporary bytes", async (t) => {
    for (const fault of [
        "same",
        "earlier",
        "different",
        "comment",
        "permission",
        "page",
        "directory",
        "wrong-home",
        "legacy"
    ])
        await t.test(fault, async (t) => {
            const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-port-guard-"));
            t.after(() => fs.rmSync(home, { recursive: true, force: true }));
            const file = path.join(home, "config.yaml");
            const original = "# local\nmixed-port: 7890\nallow-lan: false\n";
            fs.writeFileSync(file, original);
            const owner = Object.assign(new EventEmitter(), { isDestroyed: () => false, mainFrame: {} });
            const directories = new RepositoryDirectories({
                fs,
                path,
                platform: process.platform,
                allowedHomes: [home]
            });
            const allowed = directories.home.bind(directories);
            const local = directories.localFile.bind(directories);
            const parent = await fs.promises.realpath(home);
            const publication = [];
            let attempted = 0,
                opened = 0;
            const repository = createCoreConfigRepository({
                fs: {
                    promises: {
                        ...fs.promises,
                        async rename(...args) {
                            await fs.promises.rename(...args);
                            publication.push("renamed");
                        },
                        async open(...args) {
                            // POSIX also flushes the parent after publishing the file.
                            if (args[1] === "r") {
                                publication.push("open parent");
                                assert.equal(args[0], parent);
                                const directory = await fs.promises.open(...args);
                                return {
                                    async sync() {
                                        await directory.sync();
                                        publication.push("synced");
                                    },
                                    async close() {
                                        await directory.close();
                                        publication.push("closed");
                                    }
                                };
                            }
                            // The operation itself may reject. Assert attempts outside its rejection path.
                            attempted++;
                            assert.equal(path.dirname(args[0]), parent);
                            assert.deepEqual(args.slice(1), ["wx", 0o600]);
                            const descriptor = await fs.promises.open(...args);
                            opened++;
                            if (fault === "different") fs.writeFileSync(file, original.replace("7890", "21212"));
                            if (fault === "comment") fs.writeFileSync(file, original + "# newer\n");
                            if (fault === "page") owner.emit("did-start-navigation", {}, "file:///other", false, true);
                            if (fault === "directory")
                                directories.home = async (...a) => path.join(await allowed(...a), "other");
                            if (fault === "permission")
                                directories.localFile = async (...a) => {
                                    await local(...a);
                                    throw Error("path retired");
                                };
                            return descriptor;
                        }
                    }
                },
                path,
                yaml
            });
            const service = new CoreConfigurationService({
                getMainWindow: () => ({ webContents: owner }),
                directories,
                createConfig: () => repository
            });
            const request = {
                home: fault === "wrong-home" ? path.join(home, "other") : home,
                key: "mixed-port",
                value: 24001
            };
            if (fault !== "legacy") request.expectedMixedPort = fault === "earlier" ? 21212 : 7890;
            const action = service.execute({ sender: owner, senderFrame: owner.mainFrame }, "update-value", request);
            const success = fault === "same" || fault === "legacy";
            if (success) await action;
            else await assert.rejects(action);
            assert.equal(attempted, opened);
            assert.equal(opened, fault === "wrong-home" || fault === "earlier" ? 0 : 1);
            const published = success ? ["renamed"] : [];
            if (success && process.platform !== "win32") published.push("open parent", "synced", "closed");
            assert.deepEqual(publication, published);
            const expected = success
                ? original.replace("7890", "24001")
                : fault === "different"
                  ? original.replace("7890", "21212")
                  : fault === "comment"
                    ? original + "# newer\n"
                    : original;
            assert.equal(fs.readFileSync(file, "utf8"), expected);
            assert.deepEqual(fs.readdirSync(home), ["config.yaml"]);
        });
});

test("random recovery reports the active port separately from the confirmed startup file", async (t) => {
    for (const fault of [
        "denied",
        "unknown",
        "saved",
        "lost",
        "external",
        "retired",
        "saved-change",
        "changed",
        "zero",
        "unreachable",
        "invalid",
        "status",
        "newer",
        "same",
        "retired-read"
    ])
        for (const locale of ["zh-CN", "en-US"])
            await t.test(fault + " " + locale, async (t) => {
                const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-port-config-"));
                t.after(() => fs.rmSync(home, { force: true, recursive: true }));
                const file = path.join(home, "config.yaml");
                fs.writeFileSync(file, "# initial\nmixed-port: 7890\n");
                const calls = [],
                    notices = [],
                    writes = [],
                    probes = [],
                    requests = [];
                let actual = 0;
                const repository = createCoreConfigRepository({
                    path,
                    yaml,
                    fs: {
                        promises: {
                            ...fs.promises,
                            async open(name, ...args) {
                                if (path.basename(name).startsWith(".config.yaml.")) {
                                    writes.push("open");
                                    if (fault === "denied")
                                        throw Object.assign(Error("private write detail"), { code: "EACCES" });
                                }
                                return fs.promises.open(name, ...args);
                            }
                        }
                    }
                });
                const owner = Object.assign(new EventEmitter(), { isDestroyed: () => false, mainFrame: {} });
                const service = new CoreConfigurationService({
                    getMainWindow: () => ({ webContents: owner }),
                    directories: {
                        async home(value) {
                            assert.equal(value, home);
                            return home;
                        },
                        async localFile(dir) {
                            assert.equal(dir, home);
                        }
                    },
                    createConfig: () => repository
                });
                const client = createCoreConfigClient({
                    ipcRenderer: {
                        async invoke(_channel, operation, payload) {
                            requests.push(operation);
                            if (fault === "unknown" && operation === "load") throw Error("private read failure");
                            const value = await service.execute(
                                { sender: owner, senderFrame: owner.mainFrame },
                                operation,
                                payload
                            );
                            if (operation === "update-value" && fault === "saved-change") actual = 31002;
                            if (operation === "load" && fault === "changed") actual = 31002;
                            if (operation === "load" && fault === "zero") actual = 0;
                            if (operation === "update-value" && !["saved", "saved-change"].includes(fault)) {
                                if (fault === "external") fs.writeFileSync(file, "# external\nmixed-port: 24001\n");
                                if (fault === "retired") model.coreRunRevision++;
                                throw Error("private missing acknowledgment");
                            }
                            return { ok: true, value };
                        }
                    }
                });
                const page = homePage({
                    getLanguage: () => createTranslator(locale),
                    getPort: async () => 30001,
                    sleep: async () => {},
                    checkMixedPort: async (port) => {
                        probes.push(port);
                        return true;
                    },
                    updateYaml: async (target, key, port) => {
                        assert.equal(target, file);
                        return client.update(home, key, port);
                    },
                    readMixedPort: async (origin) => (await client.load(origin))["mixed-port"],
                    showMessageBox: async (options) => {
                        if (options.type === "warning") return { response: 1 };
                        notices.push(options.message);
                        return { response: 0 };
                    },
                    notify: (_title, message) => notices.push(message)
                });
                const model = reactive({
                    ...page.methods,
                    clashPath: home,
                    clashStatus: "connected",
                    clashMixedPort: 0,
                    confData: { "mixed-port": 7890 },
                    settings: { randomMixedPort: true },
                    isResolvingMixedPortConflict: false,
                    coreRunRevision: 1,
                    clashApi: {
                        async getConfig(options) {
                            calls.push(["read", actual]);
                            if (writes.includes("open")) {
                                assert.equal(options.timeout, 1000);
                                if (fault === "unreachable") throw Error("private core error");
                                if (fault === "invalid") return { status: 200, data: { "mixed-port": 65536 } };
                                if (fault === "status") return { status: 500, data: { "mixed-port": actual } };
                                if (fault === "retired-read") model.coreRunRevision++;
                                if (fault === "same") model.clashMixedPort = actual;
                                if (fault === "newer") {
                                    const previous = actual;
                                    actual = 31002;
                                    model.clashMixedPort = actual;
                                    return { status: 200, data: { "mixed-port": previous } };
                                }
                            }
                            return { status: 200, data: { "mixed-port": actual } };
                        },
                        async patchConfig(value) {
                            actual = value["mixed-port"];
                            calls.push(["patch", actual]);
                            return { status: 204 };
                        }
                    },
                    setConfData({ data }) {
                        writes.push("publish");
                        this.confData = data;
                    },
                    patchSettings() {
                        writes.push("random");
                    }
                });
                const { cfwHomeState } = createHomeWorkflowCapabilities(model);
                const { watch } = createGeneralPageOptions({});
                const screen = mountView({
                    data: () => ({ homeState: cfwHomeState, port: 7890 }),
                    computed: { mixedPort: () => model.confData["mixed-port"] },
                    watch,
                    render() {
                        return null;
                    }
                });
                const visiblePorts = [];
                screen.vm.$watch("port", (value) => visiblePorts.push(value), { immediate: true });
                await model.checkMixedPortConflict();
                await nextTick();
                const published = ["saved", "lost", "same"].includes(fault);
                const changed = ["changed", "saved-change", "zero", "newer"].includes(fault);
                const cannotRead = ["unreachable", "invalid", "status"].includes(fault);
                const retired = ["retired", "retired-read"].includes(fault);
                if (changed) {
                    assert.equal(model.clashMixedPort, actual);
                    assert.notDeepEqual(notices, ["30001"]);
                }
                assert.deepEqual(calls, [
                    ["read", 0],
                    ["read", 0],
                    ["read", 0],
                    ["patch", 30001],
                    ["read", 30001],
                    ...(fault === "retired" ? [] : [["read", fault === "newer" ? 30001 : actual]])
                ]);
                assert.deepEqual(probes, [30001]);
                assert.deepEqual(writes, published ? ["open", "publish"] : ["open"]);
                assert.deepEqual(
                    requests,
                    ["saved", "retired", "saved-change"].includes(fault) ? ["update-value"] : ["update-value", "load"]
                );
                assert.equal(
                    (await repository.loadAsync(home))["mixed-port"],
                    fault === "denied" ? 7890 : fault === "external" ? 24001 : 30001
                );
                assert.equal(model.confData["mixed-port"], published ? 30001 : 7890);
                assert.equal(model.isResolvingMixedPortConflict, false);
                assert.equal(model.settings.randomMixedPort, true);
                assert.equal(model.clashMixedPort, retired ? 0 : cannotRead ? -1 : actual);
                // The confirmed conflict is already visible when the dialog
                // opens. A retired generation must not publish a later value.
                const display = retired ? 0 : cannotRead ? -1 : actual;
                assert.equal(screen.vm.port, display);
                assert.deepEqual(visiblePorts, display === 0 ? [7890, 0] : [7890, 0, display]);
                if (retired) assert.deepEqual(notices, []);
                else if (published) assert.deepEqual(notices, ["30001"]);
                else if (changed || cannotRead) {
                    assert.equal(notices.length, 1);
                    assert.doesNotMatch(notices[0], /private|config\.yaml|EACCES|内核已启用|core is using/i);
                    assert.match(notices[0], locale === "zh-CN" ? /常规.*系统代理/ : /General.*system proxy/i);
                    assert.match(notices[0], locale === "zh-CN" ? /无法确认.*端口/ : /cannot confirm.*port/i);
                } else {
                    assert.equal(notices.length, 1);
                    assert.match(notices[0], /30001/);
                    assert.match(notices[0], locale === "zh-CN" ? /重启.*系统代理/ : /restart.*system proxy/i);
                    if (fault === "unknown")
                        assert.match(notices[0], locale === "zh-CN" ? /无法确认/ : /cannot confirm/i);
                    else assert.match(notices[0], locale === "zh-CN" ? /未保存/ : /not saved/i);
                    assert.doesNotMatch(notices[0], /private|config\.yaml|EACCES/);
                }
            });
});
