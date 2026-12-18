"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const yaml = require("../../main/node_modules/yaml");
const { registerRepositoryIpc } = require("../../main/src/main/entry/register-repository-ipc");
const { createRepositoryClients } = require("../../main/src/renderer/core/native/repository-client");
const { createCoreConfigClient } = require("../../main/src/renderer/core/native/core-config-client");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");

function harness(t, injectedFs = fs, coreConfig = false, overrides = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-repo-ipc-"));
    let repositoryIpc;
    t.after(async () => {
        await repositoryIpc?.closeWatchers();
        fs.rmSync(root, { recursive: true, force: true });
    });
    const home = path.join(root, ".config", "clash");
    fs.mkdirSync(home, { recursive: true });
    const mainFrame = {};
    const rendererListeners = new Map();
    const webContents = Object.assign(new EventEmitter(), {
        mainFrame,
        isDestroyed: () => false,
        send(channel, value) {
            rendererListeners.get(channel)?.({}, value);
        }
    });
    let settingsHandler;
    let coreHandler;
    let fileHandler;
    let directoryHandler;
    let indexHandler;
    const assets = path.join(root, "assets");
    if (coreConfig) {
        fs.mkdirSync(path.join(assets, "default"), { recursive: true });
        fs.writeFileSync(path.join(assets, "default", "Country.mmdb"), "fixture");
    }
    repositoryIpc = registerRepositoryIpc({
        ipcMain: {
            handle(channel, callback) {
                if (channel === "cfw-repository") settingsHandler = callback;
                else if (channel === "profiles-repository") indexHandler = callback;
                else if (channel === "profile-files") fileHandler = callback;
                else if (channel === "profile-directory") directoryHandler = callback;
                else {
                    assert.equal(channel, "core-config");
                    coreHandler = callback;
                }
            }
        },
        getMainWindow: () => ({ webContents }),
        fs: injectedFs,
        path,
        yaml,
        filesPath: coreConfig ? assets : undefined,
        platform: "linux",
        arch: "x64",
        getPort: async () => 23456,
        uuid: () => "",
        ...overrides,
        app: {
            isPackaged: true,
            getPath: (name) => (name === "home" ? root : path.join(root, "app.exe")),
            ...overrides.app
        }
    });
    const event = { sender: webContents, senderFrame: mainFrame };
    const clients = createRepositoryClients({
        getHome: () => home,
        ipcRenderer: {
            on: (channel, callback) => rendererListeners.set(channel, callback),
            removeListener: (channel) => rendererListeners.delete(channel),
            invoke(channel, operation, request) {
                return channel === "cfw-repository"
                    ? settingsHandler(event, operation, request)
                    : channel === "profiles-repository"
                      ? indexHandler(event, operation, request)
                      : fileHandler(event, operation, request);
            }
        }
    });
    return { root, home, indexHandler, settingsHandler, coreHandler, fileHandler, directoryHandler, event, clients };
}

test("directory restart freezes old-page persistence until a full restart, without moving profiles", async (t) => {
    const calls = [];
    const rootApp = { isPackaged: true, relaunch: () => calls.push("relaunch"), quit: () => calls.push("quit") };
    const host = harness(t, fs, false, { app: rootApp });
    const root = host.root;
    await host.clients.settings.saveAsync(host.home, { profilePath: "", proxyCore: "clash", custom: 42 });
    const old = path.join(host.home, "profiles"),
        target = path.join(root, "new-profiles");
    await host.clients.profiles.initialize(old);
    await host.clients.profiles.saveAsync(old, { files: [{ time: "old.yml" }], index: 0 });
    fs.writeFileSync(path.join(old, "old.yml"), "rules: []");
    const prepared = await host.directoryHandler(host.event, "prepare", { home: host.home, directory: target });
    assert.equal(prepared.ok, true);
    await assert.rejects(
        () => host.clients.settings.saveAsync(host.home, { profilePath: "wrong" }),
        /operation failed/
    );
    assert.equal(
        (
            await host.fileHandler(host.event, "create-local", {
                home: host.home,
                profilesPath: old,
                source: "rules: []"
            })
        ).ok,
        false
    );
    const committed = await host.directoryHandler(host.event, "commit", {
        home: host.home,
        token: prepared.value.token
    });
    assert.deepEqual(committed, { ok: true, value: { restarting: true } });
    const saved = yaml.parse(fs.readFileSync(path.join(host.home, "cfw-settings.yaml"), "utf8"));
    assert.equal(saved.profilePath, target);
    assert.equal(saved.proxyCore, "clash");
    assert.equal(saved.custom, 42);
    assert.equal(fs.existsSync(path.join(old, "old.yml")), true);
    assert.equal(fs.existsSync(path.join(target, "old.yml")), false);
    assert.equal(
        (await host.directoryHandler(host.event, "commit", { home: host.home, token: prepared.value.token })).ok,
        false
    );
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, ["relaunch", "quit"]);
});

test("a pending native import blocks directory restart, and reloading abandons an uncommitted preparation", async (t) => {
    let finishImport, entered;
    const dialogEntered = new Promise((resolve) => {
        entered = resolve;
    });
    const host = harness(t, fs, false, {
        dialog: {
            showOpenDialog: () =>
                new Promise((resolve) => {
                    finishImport = resolve;
                    entered();
                })
        }
    });
    await host.clients.settings.saveAsync(host.home, {});
    const folder = path.join(host.home, "profiles");
    await host.clients.profiles.initialize(folder);
    const importing = host.fileHandler(host.event, "import-dialog", { home: host.home, profilesPath: folder });
    const request = { home: host.home, directory: path.join(host.root, "new") };
    assert.equal((await host.directoryHandler(host.event, "prepare", request)).code, "CFW_PROFILE_ACTIVITY_BUSY");
    await dialogEntered;
    finishImport({ canceled: true });
    await importing;
    assert.equal((await host.directoryHandler(host.event, "prepare", request)).ok, true);
    host.event.sender.emit("did-start-navigation", {}, "file:///fixture", false, true);
    await assert.doesNotReject(() => host.clients.settings.saveAsync(host.home, { restored: true }));
    assert.equal((await host.directoryHandler({ ...host.event, senderFrame: {} }, "prepare", request)).ok, false);
});

test("profile import native dialog translates its title and open button while keeping YAML filters", async (t) => {
    let language = 0;
    const labels = createTranslator(() => language),
        dialogs = [];
    const host = harness(t, fs, false, {
        getLanguage: () => labels,
        dialog: {
            showOpenDialog: async (_window, options) => {
                dialogs.push(options);
                return { canceled: true };
            }
        }
    });
    const folder = path.join(host.home, "profiles");
    await host.clients.profiles.initialize(folder);
    for (language of [0, 1, 0]) {
        assert.deepEqual(
            await host.fileHandler(host.event, "import-dialog", { home: host.home, profilesPath: folder }),
            { ok: true, value: [] }
        );
        assert.equal(dialogs.at(-1).title, labels.import());
        assert.equal(dialogs.at(-1).buttonLabel, labels.open());
        assert.deepEqual(dialogs.at(-1).filters, [{ name: "YAML", extensions: ["yml", "yaml"] }]);
    }
});

test("profile file IPC reads only saved identities and rejects orphan cleanup", async (t) => {
    const { clients, home, fileHandler, event } = harness(t);
    const folder = path.join(home, "profiles");
    await clients.profiles.initialize(folder);
    await clients.profiles.saveAsync(folder, { files: [{ time: "1.yml" }], index: 0 });
    for (const name of ["1.yml", "2.yml", "notes.yml"]) fs.writeFileSync(path.join(folder, name), "rules: []");
    const old = new Date(Date.now() - 40 * 86400000);
    for (const name of ["1.yml", "2.yml", "notes.yml"]) fs.utimesSync(path.join(folder, name), old, old);
    assert.equal(await clients.profiles.readProfile(folder, "1.yml"), "rules: []");
    await clients.profiles.writeProfile(folder, "1.yml", "rules: [MATCH,DIRECT]");
    assert.equal(await clients.profiles.readProfile(folder, "1.yml"), "rules: [MATCH,DIRECT]");
    await assert.rejects(() => clients.profiles.writeProfile(folder, "list.yml", "arbitrary list"), /operation failed/);
    await assert.rejects(() => clients.profiles.readProfile(folder, "../outside.yml"), /operation failed/);
    assert.equal(
        (
            await fileHandler({ ...event, senderFrame: {} }, "read-profile", {
                home,
                profilesPath: folder,
                time: "1.yml"
            })
        ).ok,
        false
    );
    assert.ok((await clients.profiles.modificationTimes(folder))["1.yml"] > old.getTime());
    assert.equal((await fileHandler(event, "cleanup-orphans", { home, profilesPath: folder })).ok, false);
    assert.equal(fs.existsSync(path.join(folder, "1.yml")), true);
    assert.equal(fs.existsSync(path.join(folder, "notes.yml")), true);
    assert.equal(fs.existsSync(path.join(folder, "2.yml")), true);
});

test("recovered indexes retain every old orphan and safe diagnostics expose only stable codes", async (t) => {
    const logs = [];
    const { clients, home, fileHandler, event } = harness(t, fs, false, {
        logger: { warn: (value) => logs.push(value) }
    });
    const folder = path.join(home, "profiles");
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, "list.yml"), "null");
    for (const name of ["1.yml", "2.yml"]) {
        fs.writeFileSync(path.join(folder, name), name === "1.yml" ? "rules: []" : "[broken");
        const old = new Date(Date.now() - 40 * 86400000);
        fs.utimesSync(path.join(folder, name), old, old);
    }
    await clients.profiles.initialize(folder);
    assert.equal((await fileHandler(event, "cleanup-orphans", { home, profilesPath: folder })).ok, false);
    assert.ok(fs.existsSync(path.join(folder, "2.yml")));
    fs.writeFileSync(path.join(folder, "list.yml"), "files: [{time: '../private.yml'}]\nindex: 0");
    await assert.rejects(() => clients.profiles.loadAsync(folder), { code: "CFW_PROFILES_INVALID" });
    assert.equal(logs.at(-1), "Repository load: CFW_PROFILES_INVALID; file=list.yml");
});

test("custom profile directories retain old files and backup references on rejected cleanup", async (t) => {
    const { home, root, clients, fileHandler, event } = harness(t);
    const folder = path.join(root, "custom-profiles");
    await clients.settings.saveAsync(home, { profilePath: folder });
    await clients.profiles.initialize(folder);
    await clients.profiles.saveAsync(folder, { files: [{ time: "123-ABC.yml" }], index: 0 });
    const names = ["123-ABC.yml", "2024.yml", "456.yml", "notes.yml"];
    const old = new Date(Date.now() - 40 * 86400000);
    for (const name of names) {
        fs.writeFileSync(path.join(folder, name), "rules: []");
        fs.utimesSync(path.join(folder, name), old, old);
    }
    fs.writeFileSync(path.join(folder, "list.yml.bak"), "files: [{time: '456.yml'}]\nindex: 0");
    assert.equal((await fileHandler(event, "cleanup-orphans", { home, profilesPath: folder })).ok, false);
    for (const name of names) assert.equal(fs.readFileSync(path.join(folder, name), "utf8"), "rules: []");
});

test("profile copies, Diff companions and watchers remain inside the configured folder", async (t) => {
    const pending = { readers: 0, writerHandles: 0, watchers: 0 };
    const trackedFs = {
        ...fs,
        promises: {
            ...fs.promises,
            async readFile(...args) {
                pending.readers++;
                try {
                    return await fs.promises.readFile(...args);
                } finally {
                    pending.readers--;
                }
            },
            async open(...args) {
                const handle = await fs.promises.open(...args);
                pending.writerHandles++;
                const close = handle.close.bind(handle);
                let closed = false;
                handle.close = async () => {
                    try {
                        return await close();
                    } finally {
                        if (!closed) {
                            closed = true;
                            pending.writerHandles--;
                        }
                    }
                };
                return handle;
            }
        },
        watch(...args) {
            const watcher = fs.watch(...args);
            pending.watchers++;
            watcher.once("close", () => {
                pending.watchers--;
            });
            return watcher;
        }
    };
    const { clients, home } = harness(t, trackedFs);
    const folder = path.join(home, "profiles");
    await clients.profiles.initialize(folder);
    await clients.profiles.saveAsync(folder, { files: [{ time: "1.yml" }], index: 0 });
    fs.writeFileSync(path.join(folder, "1.yml"), "rules: []");
    const copied = await clients.profiles.createLocal(folder, "1.yml");
    assert.equal(fs.readFileSync(path.join(folder, copied), "utf8"), "rules: []");
    await assert.rejects(() => clients.profiles.createLocal(folder, "../config.yaml"), /operation failed/);
    assert.deepEqual(await clients.profiles.readDiff(folder, "1.yml"), { initialized: false });
    assert.deepEqual(await clients.profiles.initializeDiff(folder, "1.yml"), {
        initialized: true,
        base: "rules: []",
        change: "rules: []"
    });
    await clients.profiles.writeDiff(folder, "1.yml", "rules: [MATCH,DIRECT]");
    assert.equal((await clients.profiles.readDiff(folder, "1.yml")).change, "rules: [MATCH,DIRECT]");
    await clients.profiles.deleteDiff(folder, "1.yml");
    assert.equal(fs.existsSync(path.join(folder, "1.yml")), true);
    assert.equal(fs.existsSync(path.join(folder, "1.base.yml")), false);
    let notified;
    const changed = new Promise((resolve) => {
        notified = resolve;
    });
    const watcher = clients.profiles.watch(folder, notified);
    t.after(() => watcher.close());
    await watcher.ready;
    await clients.profiles.writeProfile(folder, "1.yml", "rules: [MATCH,REJECT]");
    const timeout = setTimeout(() => notified("timed-out"), 2000);
    assert.equal(await changed, "1.yml");
    clearTimeout(timeout);
    await watcher.close();
    assert.deepEqual(
        pending,
        { readers: 0, writerHandles: 0, watchers: 0 },
        "stop acknowledges all reader, writer and native watcher handles before directory removal"
    );
});

test("repository IPC persists settings and profile lists without exposing filesystem operations", async (t) => {
    const { clients, home } = harness(t);
    await clients.settings.saveAsync(home, { proxyCore: "mihomo", language: 1, randomMixedPort: false });
    let language;
    assert.equal(
        (
            await clients.settings.loadAsync(home, (value) => {
                language = value;
            })
        ).proxyCore,
        "mihomo"
    );
    assert.equal(language, 1);
    const folder = path.join(home, "profiles");
    await clients.profiles.initialize(folder);
    assert.deepEqual(await clients.profiles.loadAsync(folder), { files: [], index: -1 });
    const profiles = { files: [{ name: "example", time: "1.yml" }], index: 0 };
    await clients.profiles.saveAsync(folder, profiles);
    assert.deepEqual(await clients.profiles.loadAsync(folder), profiles);
});

test("startup profile initialization copies and selects the default through the native repository before any Profiles route", async (t) => {
    const { clients, home } = harness(t);
    const folder = path.join(home, "profiles");
    const source = "# initial settings\nmixed-port: 7890\nallow-lan: false\n";
    fs.writeFileSync(path.join(home, "config.yaml"), source);
    await clients.profiles.initialize(folder, { createDefault: true });
    const initial = await clients.profiles.loadAsync(folder);
    assert.equal(initial.index, 0);
    assert.equal(initial.files.length, 1);
    assert.equal(initial.files[0].name, "config.yaml");
    assert.equal(await clients.profiles.readProfile(folder, initial.files[0].time), source);
    await clients.profiles.initialize(folder, { createDefault: true });
    assert.deepEqual(await clients.profiles.loadAsync(folder), initial);
});

test("repository IPC rejects untrusted frames, arbitrary operations and unconfigured paths", async (t) => {
    const { settingsHandler, indexHandler, event, home, root } = harness(t);
    for (const [requestEvent, operation, request] of [
        [{ ...event, sender: {} }, "settings-load", { home }],
        [{ ...event, senderFrame: {} }, "settings-load", { home }],
        [event, "readFile", { home }],
        [event, "settings-save", { home: root, settings: {} }],
        [event, "profiles-save", { home, profilesPath: root, profiles: { files: [], index: -1 } }]
    ]) {
        const result = operation.startsWith("profiles-")
            ? await indexHandler(requestEvent, "save", request)
            : await settingsHandler(requestEvent, operation, request);
        assert.equal(result.ok, false);
    }
    assert.deepEqual(fs.readdirSync(home), []);
});

test("repository client reports failed atomic writes without exposing sensitive errors or changing disk state", async (t) => {
    const failingFs = {
        ...fs,
        promises: {
            ...fs.promises,
            async rename() {
                throw new Error("sensitive filesystem diagnostic");
            }
        }
    };
    const { home, clients } = harness(t, failingFs);
    fs.writeFileSync(path.join(home, "cfw-settings.yaml"), "proxyCore: clash\n");
    await assert.rejects(
        () => clients.settings.saveAsync(home, { proxyCore: "mihomo" }),
        (error) => {
            assert.equal(error.message, "Application repository operation failed");
            return true;
        }
    );
    assert.equal(yaml.parse(fs.readFileSync(path.join(home, "cfw-settings.yaml"), "utf8")).proxyCore, "clash");
    assert.deepEqual(fs.readdirSync(home), ["cfw-settings.yaml"]);
});

test("repository IPC rejects a default profile directory redirected outside the application home, including a restart target", async (t) => {
    const { home, root, clients, directoryHandler, event } = harness(t);
    const outside = path.join(root, "outside");
    fs.mkdirSync(outside);
    try {
        fs.symlinkSync(outside, path.join(home, "profiles"), process.platform === "win32" ? "junction" : "dir");
    } catch (error) {
        if (["EPERM", "EACCES"].includes(error.code)) {
            t.skip("Directory symlinks are unavailable");
            return;
        }
        throw error;
    }
    await assert.rejects(() => clients.profiles.initialize(path.join(home, "profiles")), /repository operation failed/);
    assert.deepEqual(fs.readdirSync(outside), []);
    await clients.settings.saveAsync(home, { profilePath: path.join(root, "custom") });
    assert.equal((await directoryHandler(event, "prepare", { home, directory: "" })).ok, false);
    await assert.doesNotReject(() =>
        clients.settings.saveAsync(home, { profilePath: path.join(root, "custom"), retained: true })
    );
    assert.deepEqual(fs.readdirSync(outside), []);
});

test("core configuration IPC initializes fixed assets and preserves a manual mixed port while randomizing its controller", async (t) => {
    const { home, root, coreHandler, event, clients } = harness(t, fs, true);
    const core = createCoreConfigClient({
        shouldReplaceWintun: async () => false,
        ipcRenderer: {
            invoke(channel, operation, request) {
                assert.equal(channel, "core-config");
                return coreHandler(event, operation, request);
            }
        }
    });
    await core.initialize(home, "untrusted assets directory");
    const initial = await core.load(home);
    assert.equal(initial["allow-lan"], false);
    assert.equal(initial["external-controller"], "127.0.0.1:9090");
    fs.writeFileSync(path.join(home, "config.yaml"), "mixed-port: 7894\nexternal-controller: 127.0.0.1:9090\n");
    await clients.settings.saveAsync(home, { randomMixedPort: false, randomControllerPort: true });
    let changed;
    await core.randomizePorts({
        clashPath: home,
        lightweightMode: false,
        onChange: (value) => {
            changed = value;
        }
    });
    assert.equal(changed["mixed-port"], 7894);
    assert.equal(changed["external-controller"], "127.0.0.1:23456");
    assert.equal((await core.load(home))["mixed-port"], 7894);
    assert.equal((await coreHandler({ ...event, senderFrame: {} }, "load", { home })).ok, false);
    assert.equal((await coreHandler(event, "initialize", { home: path.join(root, "arbitrary") })).ok, false);
    assert.equal(fs.existsSync(path.join(root, "arbitrary")), false);
});

test("core configuration edits restrict owned keys and reset preserves unrelated files", async (t) => {
    const { home, coreHandler, event } = harness(t, fs, true);
    const core = createCoreConfigClient({
        shouldReplaceWintun: async () => false,
        ipcRenderer: {
            invoke: (_channel, operation, request) => coreHandler(event, operation, request)
        }
    });
    await core.initialize(home);
    await core.update(home, "mixed-port", "12345");
    assert.equal((await core.load(home))["mixed-port"], 12345);
    await assert.rejects(() => core.update(home, "mixed-port", "12345 & injected"), /operation failed/);
    await assert.rejects(() => core.update(home, "external-controller", "0.0.0.0:12345"), /operation failed/);
    await assert.rejects(() => core.update(home, "secret", ""), /operation failed/);
    const updatedSecret = require("node:crypto").randomUUID();
    await core.update(home, "secret", updatedSecret);
    assert.ok((await core.load(home)).secret === updatedSecret);
    assert.equal((await core.load(home))["external-controller"], "127.0.0.1:9090");
    assert.ok((await core.metadata(home)).geoipModifiedAt > 0);
    fs.writeFileSync(path.join(home, "unrelated.txt"), "keep");
    await core.reset(home);
    assert.equal(fs.existsSync(path.join(home, "config.yaml")), false);
    assert.equal(fs.existsSync(path.join(home, "Country.mmdb")), false);
    assert.equal(fs.readFileSync(path.join(home, "unrelated.txt"), "utf8"), "keep");
});

test("asynchronous settings IPC validates sender, operation and directory before durable writes", async (t) => {
    const forbid = () => {
        throw Error("settings invoke must not use synchronous IO");
    };
    const host = harness(t, {
        ...fs,
        realpathSync: forbid,
        existsSync: forbid,
        readFileSync: forbid,
        writeFileSync: forbid,
        renameSync: forbid
    });
    const result = await host.settingsHandler(host.event, "settings-save", {
        home: host.home,
        settings: { proxyCore: "clash", randomMixedPort: false }
    });
    assert.equal(result.ok, true);
    const loaded = await host.settingsHandler(host.event, "settings-load", { home: host.home });
    assert.equal(loaded.value.settings.proxyCore, "clash");
    assert.equal(loaded.value.settings.randomMixedPort, false);
    for (const [event, operation, request] of [
        [{ ...host.event, senderFrame: {} }, "settings-save", { home: host.home, settings: {} }],
        [{ ...host.event, sender: {} }, "settings-load", { home: host.home }],
        [host.event, "profiles-load", { home: host.home }],
        [host.event, "settings-save", { home: host.root, settings: {} }],
        [host.event, "settings-save", { home: host.home, settings: [] }]
    ])
        assert.equal((await host.settingsHandler(event, operation, request)).ok, false);
    assert.equal(yaml.parse(fs.readFileSync(path.join(host.home, "cfw-settings.yaml"), "utf8")).proxyCore, "clash");
});

test("profile import consent survives route navigation but cannot import into a replaced dashboard document", async (t) => {
    let complete, entered;
    const started = new Promise((resolve) => {
        entered = resolve;
    });
    const selected = new Promise((resolve) => {
        complete = resolve;
    });
    const host = harness(t, fs, false, {
        dialog: {
            showOpenDialog: () => {
                entered();
                return selected;
            }
        }
    });
    const folder = path.join(host.home, "profiles");
    await host.clients.profiles.initialize(folder);
    const file = path.join(host.root, "selected.yml");
    fs.writeFileSync(file, "rules: []");
    const importing = host.fileHandler(host.event, "import-dialog", { home: host.home, profilesPath: folder });
    await started;
    host.event.sender.emit("did-start-navigation", {}, "file:///dashboard#/settings", true, true);
    host.event.sender.emit("did-start-navigation", {}, "file:///dashboard", false, true);
    complete({ canceled: false, filePaths: [file] });
    assert.deepEqual(await importing, { ok: false, error: "Profile file operation failed" });
    assert.deepEqual(
        fs.readdirSync(folder).filter((name) => /^\d/.test(name)),
        []
    );
});

test("settings, profiles, diff content, core configuration and directory preparation use asynchronous host filesystem access", async (t) => {
    const host = harness(t, { promises: fs.promises, watch: fs.watch }, true);
    const folder = path.join(host.home, "profiles");
    assert.equal((await host.coreHandler(host.event, "initialize", { home: host.home })).ok, true);
    await host.clients.settings.saveAsync(host.home, { proxyCore: "clash", randomMixedPort: false });
    await host.clients.profiles.initialize(folder, { createDefault: true });
    const list = await host.clients.profiles.loadAsync(folder),
        time = list.files[0].time;
    assert.match(await host.clients.profiles.readProfile(folder, time), /mixed-port/);
    await host.clients.profiles.writeProfile(folder, time, "rules: []\n");
    await host.clients.profiles.initializeDiff(folder, time);
    assert.equal((await host.clients.profiles.readDiff(folder, time)).base, "rules: []\n");
    assert.equal(
        (await host.coreHandler(host.event, "update-value", { home: host.home, key: "mixed-port", value: 7896 })).ok,
        true
    );
    assert.equal((await host.coreHandler(host.event, "load", { home: host.home })).value["mixed-port"], 7896);
    const prepared = await host.directoryHandler(host.event, "prepare", {
        home: host.home,
        directory: path.join(host.root, "next-profiles")
    });
    assert.equal(prepared.ok, true);
    assert.equal(
        (await host.directoryHandler(host.event, "cancel", { home: host.home, token: prepared.value.token })).ok,
        true
    );
    assert.equal((await host.clients.settings.loadAsync(host.home)).proxyCore, "clash");
});

test("a reloaded dashboard reads after an already admitted profile write and its newer save remains last", async (t) => {
    let complete,
        entered,
        hold = true;
    const gate = new Promise((resolve) => {
            complete = resolve;
        }),
        started = new Promise((resolve) => {
            entered = resolve;
        });
    const host = harness(t, {
        ...fs,
        promises: {
            ...fs.promises,
            async rename(from, to) {
                if (hold && path.basename(to) === "1.yml") {
                    hold = false;
                    entered();
                    await gate;
                }
                return fs.promises.rename(from, to);
            }
        }
    });
    const folder = path.join(host.home, "profiles");
    await host.clients.profiles.initialize(folder);
    await host.clients.profiles.saveAsync(folder, { files: [{ time: "1.yml" }, { time: "2.yml" }], index: 0 });
    fs.writeFileSync(path.join(folder, "1.yml"), "initial");
    fs.writeFileSync(path.join(folder, "2.yml"), "independent");
    const first = host.clients.profiles.writeProfile(folder, "1.yml", "accepted old document");
    await started;
    host.event.sender.emit("did-start-navigation", {}, "file:///dashboard", false, true);
    let readSettled = false;
    const reading = host.clients.profiles.readProfile(folder, "1.yml").then((value) => {
        readSettled = true;
        return value;
    });
    const saving = host.clients.profiles.writeProfile(folder, "1.yml", "new document");
    assert.equal(await host.clients.profiles.readProfile(folder, "2.yml"), "independent");
    assert.equal(readSettled, false, "same-file readers wait while unrelated files stay available");
    complete();
    await first;
    assert.equal(await reading, "accepted old document");
    await saving;
    assert.equal(fs.readFileSync(path.join(folder, "1.yml"), "utf8"), "new document");
});
test("profile content admission cannot reorder a read ahead of an earlier write's asynchronous path authorization", async (t) => {
    let complete,
        entered,
        hold = false;
    const gate = new Promise((resolve) => {
            complete = resolve;
        }),
        started = new Promise((resolve) => {
            entered = resolve;
        });
    const host = harness(t, {
        ...fs,
        promises: {
            ...fs.promises,
            async realpath(file) {
                if (hold && path.basename(String(file)) === "1.yml") {
                    hold = false;
                    entered();
                    await gate;
                }
                return fs.promises.realpath(file);
            }
        }
    });
    const folder = path.join(host.home, "profiles");
    await host.clients.profiles.initialize(folder);
    await host.clients.profiles.saveAsync(folder, { files: [{ time: "1.yml" }], index: 0 });
    fs.writeFileSync(path.join(folder, "1.yml"), "initial");
    hold = true;
    const writing = host.clients.profiles.writeProfile(folder, "1.yml", "new content");
    await started;
    let readSettled = false;
    const reading = host.clients.profiles.readProfile(folder, "1.yml").then((value) => {
        readSettled = true;
        return value;
    });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(readSettled, false);
    complete();
    await writing;
    assert.equal(await reading, "new content");
});
