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
if (!globalThis.crypto) globalThis.crypto = require("node:crypto").webcrypto;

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
        send(channel, ...args) {
            rendererListeners.get(channel)?.({}, ...args);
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
    return {
        root,
        home,
        indexHandler,
        settingsHandler,
        coreHandler,
        fileHandler,
        directoryHandler,
        event,
        clients,
        settings: repositoryIpc.settings
    };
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

test("stale graphical and text saves cannot replace new dynamic groups, MRS definitions or routing rules", async (t) => {
    const { ProfileDocumentSession } = require("../../main/src/renderer/features/profiles/profile-document-session");
    // Guarded writes review the real file. Windows Node 22.12 may only report its volume on the handle.
    const { clients, home } = harness(t, fs, false, { platform: process.platform });
    const folder = path.join(home, "profiles");
    const time = "1.yml";
    await clients.profiles.initialize(folder);
    await clients.profiles.saveAsync(folder, { files: [{ time }], index: 0 });
    const file = path.join(folder, time);
    const source = "rules: [ 'MATCH,DIRECT' ]\n";
    const refreshed = yaml.stringify({
        "proxy-groups": [{ name: "automatic", type: "select", "include-all": true }],
        "rule-providers": { local: { type: "file", path: "rules.mrs", format: "mrs", behavior: "domain" } },
        rules: ["RULE-SET,local,automatic", "MATCH,DIRECT"]
    });
    fs.writeFileSync(file, source);
    const session = new ProfileDocumentSession({ repository: clients.profiles, codec: yaml });
    const view = { profilesPath: folder, profileName: time };
    const old = await session.read(view);
    fs.writeFileSync(file, refreshed);
    await assert.rejects(session.write(view, old), /operation failed/);
    await assert.rejects(clients.profiles.writeProfile(folder, time, "{}", undefined, source), /operation failed/);
    assert.equal(fs.readFileSync(file, "utf8"), refreshed);
    const current = await session.read(view);
    current.rules.push("MATCH,REJECT");
    assert.equal(await session.write(view, current), true);
    current.rules.pop();
    assert.equal(await session.write(view, current), true);
    assert.deepEqual(yaml.parse(fs.readFileSync(file, "utf8")), yaml.parse(refreshed));
    await assert.rejects(
        session.update(view, (doc) => {
            doc.rules = [];
            fs.writeFileSync(file, source);
        }),
        /operation failed/
    );
    assert.equal(fs.readFileSync(file, "utf8"), source);
    assert.ok(!fs.readdirSync(folder).some((name) => name.startsWith(".1.yml.")));
});

test("a profile review reuses only a stable version of the same authorized file", async (t) => {
    let reads = 0;
    let invalid;
    let afterRead;
    const { home, clients, fileHandler, event } = harness(
        t,
        {
            ...fs,
            promises: {
                ...fs.promises,
                async lstat(name, options) {
                    const stat = await fs.promises.lstat(name, options);
                    if (name === file && invalid) stat[invalid] = 0n;
                    return stat;
                },
                async open(name, ...args) {
                    const handle = await fs.promises.open(name, ...args);
                    if (name !== file) return handle;
                    if (invalid === "dev") {
                        const stat = handle.stat.bind(handle);
                        handle.stat = async (options) => Object.assign(await stat(options), { dev: 0n });
                    }
                    const read = handle.readFile.bind(handle);
                    handle.readFile = async (...options) => {
                        reads++;
                        const result = await read(...options);
                        afterRead?.();
                        return result;
                    };
                    return handle;
                }
            }
        },
        false,
        { platform: process.platform }
    );
    const folder = path.join(home, "profiles");
    const time = "one.yml";
    const file = path.join(folder, time);
    const { profiles } = clients;
    const review = (version) => profiles.reviewProfile(folder, time, version);
    await profiles.initialize(folder);
    await profiles.saveAsync(folder, { files: [{ time }], index: 0 });
    const write = (source, mtime) => {
        fs.writeFileSync(file, source);
        fs.utimesSync(file, mtime, mtime);
    };
    write("a: 1", 1600000000);
    const first = await review();
    assert.equal(first.source, "a: 1");
    assert.deepEqual(Object.keys(first).sort(), ["source", "version", "writeVersion"]);
    assert.ok(/^[0-9a-f]{64}$/.test(first.version) && /^[0-9a-f]{64}$/.test(first.writeVersion));
    assert.equal((await review(first.version)) === null, true);
    assert.equal(reads, 1);
    write("a: 2", 1600000000);
    const changed = await review(first.version);
    assert.equal(changed.source, "a: 2");
    assert.equal(changed.writeVersion === first.writeVersion, true);
    assert.equal(changed.version === first.version, false);
    write("a: 2", 1600000001);
    const saved = await review(changed.version);
    assert.equal(saved.source, "a: 2");
    assert.equal(saved.writeVersion === changed.writeVersion, false);
    fs.renameSync(file, path.join(folder, "old.yml"));
    write("a: 2", 1600000001);
    const replaced = await review(saved.version);
    assert.equal(replaced.source, "a: 2");
    assert.equal(replaced.writeVersion === saved.writeVersion, false);
    const request = { home, profilesPath: folder, time, review: replaced.version };
    const invoke = (owner, operation, extra) => fileHandler(owner, operation, { ...request, ...extra });
    assert.equal((await invoke({ ...event, senderFrame: {} }, "read-profile")).ok, false);
    assert.equal((await invoke(event, "write-profile", { source: "{}" })).ok, false);
    for (const value of [{ review: false }, { time: "old.yml" }, { time: "../one.yml" }, { profilesPath: home }])
        assert.equal((await invoke(event, "read-profile", value)).ok, false);
    for (invalid of ["dev", "ino", "birthtimeNs", "ctimeNs", "mtimeNs"])
        await assert.rejects(() => review(replaced.version), /operation failed/);
    invalid = undefined;
    assert.equal(reads, 4);
    afterRead = () => write("changed during read", 1600000002);
    const interrupted = await review();
    assert.deepEqual(Object.keys(interrupted), ["unavailable"]);
    afterRead = undefined;
    const next = await review(interrupted.unavailable);
    assert.equal(next.source, "changed during read");
    afterRead = () => {
        throw Object.assign(Error("temporary read error"), { code: "EACCES" });
    };
    const denied = await review();
    assert.deepEqual(Object.keys(denied), ["unavailable"]);
    afterRead = undefined;
    const attempts = reads;
    fs.utimesSync(file, 1600000003, 1600000002);
    assert.equal(await review(denied.unavailable), null);
    assert.equal(reads, attempts);
    write("saved later", 1600000004);
    assert.equal((await review(denied.unavailable)).source, "saved later");
    assert.equal(reads, attempts + 1);
    afterRead = () => event.sender.emit("did-start-navigation", { isMainFrame: true, isSameDocument: false });
    await assert.rejects(() => review(), /operation failed/);
    afterRead = undefined;
    assert.equal(await profiles.readProfile(folder, time), "saved later");
    await profiles.saveAsync(folder, { files: [], index: -1 });
    await assert.rejects(() => review(replaced.version), /operation failed/);
});

for (const platform of ["win32", "linux"])
    test(`profile reviews and guarded saves with no path volume on ${platform} require a verified Windows handle`, async (t) => {
        let opens = 0,
            closes = 0,
            reads = 0;
        let fault,
            volume = 27n;
        const { home, clients, event } = harness(
            t,
            {
                ...fs,
                promises: {
                    ...fs.promises,
                    async lstat(name, options) {
                        const stat = await fs.promises.lstat(name, options);
                        if (name === file && options?.bigint) {
                            stat.dev = 0n;
                            if (fault === "link") stat.isSymbolicLink = () => true;
                            if (fault === "hard-link") stat.nlink = 2n;
                        }
                        return stat;
                    },
                    async open(name, ...args) {
                        if (name !== file) return fs.promises.open(name, ...args);
                        if (fault === "denied") throw Object.assign(Error("denied"), { code: "EACCES" });
                        const handle = await fs.promises.open(name, ...args);
                        opens++;
                        const openedOn = fault === "replaced" && opens > 1 ? volume + 1n : volume;
                        return {
                            async stat(options) {
                                const stat = await handle.stat(options);
                                stat.dev = fault === "missing" ? 0n : openedOn;
                                if (fault === "nanosecond") stat.mtimeNs++;
                                if (fault === "retired")
                                    event.sender.emit("did-start-navigation", {
                                        isMainFrame: true,
                                        isSameDocument: false
                                    });
                                return stat;
                            },
                            readFile(...options) {
                                reads++;
                                if (fault === "moved during read") volume++;
                                return handle.readFile(...options);
                            },
                            close() {
                                closes++;
                                return handle.close();
                            }
                        };
                    }
                }
            },
            false,
            { platform }
        );
        const folder = path.join(home, "profiles");
        const time = "one.yml";
        const file = path.join(folder, time);
        await clients.profiles.initialize(folder);
        await clients.profiles.saveAsync(folder, { files: [{ time }], index: 0 });
        fs.writeFileSync(file, "a: 1");
        const review = (version) => clients.profiles.reviewProfile(folder, time, version);
        const save = (source) => clients.profiles.writeProfile(folder, time, source, undefined, "a: 1");
        if (platform !== "win32") {
            await assert.rejects(() => review(), /operation failed/);
            await assert.rejects(() => save("a: 2"), /operation failed/);
            assert.equal(fs.readFileSync(file, "utf8"), "a: 1");
            assert.equal(opens, 0);
            return;
        }
        const first = await review();
        assert.equal(first.source, "a: 1");
        assert.equal(await review(first.version), null);
        assert.equal(reads, 1);
        assert.equal(opens, closes);
        for (fault of ["link", "hard-link", "missing", "nanosecond", "denied", "replaced"]) {
            opens = closes = 0;
            await assert.rejects(() => review(first.version), /operation failed/);
            assert.equal(opens, closes);
            if (fault === "link" || fault === "hard-link") assert.equal(opens, 0);
            assert.equal(reads, 1);
        }
        // The original handle stays valid, but the path now names the same
        // file number with identical stamps on another volume.
        fault = "moved during read";
        const interrupted = await review();
        assert.deepEqual(interrupted, { unavailable: first.writeVersion });
        fault = undefined;
        const moved = await review(interrupted.unavailable);
        assert.equal(moved.source, first.source);
        assert.notEqual(moved.writeVersion, first.writeVersion);
        assert.notEqual(moved.version, first.version);
        assert.deepEqual(await review(first.version), moved);
        assert.equal(reads, 4);
        fault = "retired";
        await assert.rejects(() => review(moved.version), /operation failed/);
        assert.equal(reads, 4);
        assert.equal(opens, closes);

        fault = "missing";
        await assert.rejects(() => save("a: 2"), /operation failed/);
        assert.equal(fs.readFileSync(file, "utf8"), "a: 1");
        fault = undefined;
        await save("a: 2");
        await assert.rejects(() => save("a: 3"), /operation failed/);
        assert.equal(fs.readFileSync(file, "utf8"), "a: 2");
        assert.equal(opens, closes);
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

test("only the active dashboard receives a committed editor replacement, never a retired document", async (t) => {
    let change, closed;
    const stopped = new Promise((resolve) => {
        closed = resolve;
    });
    const { clients, event, home, fileHandler } = harness(t, {
        promises: fs.promises,
        watch(_folder, callback) {
            change = callback;
            return Object.assign(new EventEmitter(), {
                close() {
                    this.emit("close");
                    closed();
                }
            });
        }
    });
    const profilesPath = path.join(home, "profiles");
    const time = "1.yml";
    await clients.profiles.initialize(profilesPath);
    await clients.profiles.saveAsync(profilesPath, { files: [{ time }], index: 0 });
    fs.writeFileSync(path.join(profilesPath, time), "{}");
    const calls = [];
    let notify;
    const received = new Promise((resolve) => {
        notify = resolve;
    });
    const watch = clients.profiles.watch(profilesPath, (name, apply) => {
        calls.push([name, apply?.()]);
        notify();
    });
    await watch.ready;
    for (const request of [
        { ...event, sender: {} },
        { ...event, senderFrame: {} }
    ]) {
        const result = await fileHandler(request, "write-profile", {
            home,
            profilesPath,
            time,
            editId: 1,
            source: "rules: []"
        });
        assert.equal(result.ok, false);
    }
    await clients.profiles.writeProfile(profilesPath, time, "rules: []", "editor");
    fs.writeFileSync(path.join(profilesPath, time), "proxies: []");
    change("change", time);
    await received;
    assert.equal(clients.profiles.claimEdit(profilesPath, time), false);
    assert.deepEqual(calls, [[time, true]]);
    await clients.profiles.writeProfile(profilesPath, time, "rules: []", "editor");
    fs.writeFileSync(path.join(profilesPath, time), "proxies: []");
    event.sender.emit("did-start-navigation", {}, "file:///replacement", false, true);
    await stopped;
    change("change", time);
    await watch.close();
    assert.deepEqual(calls, [[time, true]]);
});

test("strict settings recovery distinguishes a readable older file from absent, blank, damaged and denied input", async (t) => {
    let denied = false;
    const io = {
        ...fs,
        promises: {
            ...fs.promises,
            async readFile(...args) {
                if (denied) throw Object.assign(Error("fixture private preference"), { code: "EACCES" });
                return fs.promises.readFile(...args);
            }
        }
    };
    const { clients, settingsHandler, event, home, root } = harness(t, io);
    const file = path.join(home, "cfw-settings.yaml");
    const read = () => clients.settings.loadAsync(home, undefined, true);
    for (const entry of [undefined, "", "  \n# empty", "not:[valid\n", "[]", "other", "nested: ["]) {
        if (entry !== undefined) fs.writeFileSync(file, entry);
        await assert.rejects(read(), (e) => !e.message.includes(home) && !e.message.includes("nested"));
        assert.equal((await clients.settings.loadAsync(home)).proxyCore, "mihomo");
        assert.equal(fs.existsSync(file) ? fs.readFileSync(file, "utf8") : undefined, entry);
    }
    fs.writeFileSync(file, "theme: 1\nlegacyTapEnabled: true\n");
    denied = true;
    await assert.rejects(read(), (e) => !e.message.includes("private"));
    assert.equal((await clients.settings.loadAsync(home)).theme, undefined);
    denied = false;
    const older = await read();
    assert.equal(older.theme, 1);
    assert.equal(older.randomMixedPort, undefined);
    assert.deepEqual(older, await clients.settings.loadAsync(home));
    for (const [frame, request] of [
        [
            { ...event, sender: {} },
            { home, requireReadable: true }
        ],
        [
            { ...event, senderFrame: {} },
            { home, requireReadable: true }
        ],
        [event, { home: root, requireReadable: true }],
        [event, { home, requireReadable: "yes" }]
    ])
        assert.equal((await settingsHandler(frame, "settings-load", request)).ok, false);
});

test("a first fixed-port write interrupted before publication can be retried without replacing a file", async (t) => {
    const {
        SettingsStateController
    } = require("../../main/src/renderer/features/application-state/settings-state-controller");
    for (const mode of [
        "first",
        "retry",
        "ordinary",
        "reload",
        "created-by-other",
        "rejected-link",
        "cleanup",
        "cleanup-ordinary",
        "cleanup-retired",
        "cleanup-dialog",
        "cleanup-replaced",
        "denied-read",
        "deleted",
        "changed-home",
        "damaged",
        "other-frame",
        "earlier-navigation",
        "loading-navigation",
        "same-document",
        "link-entry",
        "navigation"
    ])
        await t.test(mode, async (t) => {
            let deny = mode !== "first",
                reads = 0,
                writes = 0,
                links = 0;
            const cleanup = mode.startsWith("cleanup");
            let unlinkAttempts = 0;
            const io = {
                ...fs,
                promises: {
                    ...fs.promises,
                    async lstat(file, ...args) {
                        if (mode === "link-entry" && writes && path.basename(file) === "cfw-settings.yaml")
                            return { isSymbolicLink: () => true };
                        return fs.promises.lstat(file, ...args);
                    },
                    async readFile(file, ...args) {
                        if (path.basename(file) === "cfw-settings.yaml" && ++reads === 1) {
                            if (mode === "denied-read") throw Object.assign(Error("private read"), { code: "EACCES" });
                            if (mode === "loading-navigation")
                                event.sender.emit("did-start-navigation", {}, "", false, true);
                        }
                        return fs.promises.readFile(file, ...args);
                    },
                    async open(file, ...args) {
                        if (path.basename(file).startsWith(".cfw-settings.yaml.")) {
                            writes++;
                            if (deny) {
                                deny = false;
                                throw Object.assign(Error("private create"), { code: "EACCES" });
                            }
                            if (mode === "other-frame") event.sender.mainFrame = {};
                            if (mode === "navigation") event.sender.emit("did-start-navigation", {}, "", false, true);
                        }
                        return fs.promises.open(file, ...args);
                    },
                    async link(from, to) {
                        links++;
                        if (mode === "created-by-other") fs.writeFileSync(to, "nested: { external: true }\n");
                        if (mode === "rejected-link") throw Object.assign(Error("private volume"), { code: "ENOTSUP" });
                        await fs.promises.link(from, to);
                        if (mode === "cleanup-replaced") {
                            fs.unlinkSync(from);
                            fs.writeFileSync(from, "other", { flag: "wx" });
                        }
                    },
                    async unlink(file) {
                        if (cleanup && links && path.basename(file).startsWith(".cfw-settings.yaml.")) {
                            unlinkAttempts++;
                            if (mode === "cleanup-retired")
                                event.sender.emit("did-start-navigation", {}, "", false, true);
                            throw Object.assign(Error("private cleanup"), { code: "EACCES" });
                        }
                        return fs.promises.unlink(file);
                    }
                }
            };
            const logs = [],
                warnings = [];
            const labels = createTranslator(mode === "cleanup" ? 0 : 1);
            const { clients, settingsHandler, event, home, root } = harness(t, io, false, {
                getLanguage: () => labels,
                dialog: {
                    async showMessageBox(window, options) {
                        warnings.push({ owner: window.webContents === event.sender, ...options });
                        if (mode === "cleanup-dialog") throw Error("private warning");
                        return { response: 0 };
                    }
                },
                logger: { warn: (m) => logs.push(m) }
            });
            const file = path.join(home, "cfw-settings.yaml");
            if (mode === "deleted") fs.writeFileSync(file, "theme: 0\n");
            const listeners = event.sender.listenerCount("did-start-navigation");
            const state = { clashPath: home, settings: {} };
            const context = {
                state,
                commit(_name, { obj }) {
                    state.settings = obj;
                }
            };
            const owner = new SettingsStateController({ repository: clients.settings, clone: structuredClone });
            const load = () => owner.run(context, "load");
            const patch = (obj) => owner.run(context, "patch", { obj });
            const fix = () => patch({ randomMixedPort: false });
            await load();
            t.after(() => {
                const warn = cleanup && !["cleanup-replaced", "cleanup-retired"].includes(mode);
                assert.equal(unlinkAttempts, Number(cleanup && mode !== "cleanup-replaced"));
                assert.equal(warnings.length, Number(warn));
                if (!warn) return;
                assert.deepEqual(warnings[0], {
                    owner: true,
                    type: "warning",
                    message: labels.settingsTemporaryWarning(),
                    buttons: [labels.ok()]
                });
                assert.ok(!JSON.stringify(warnings).includes(root));
                assert.doesNotMatch(JSON.stringify(warnings), /private|cfw-settings|\.tmp/);
            });
            if (mode === "first") {
                assert.equal(await fix(), true);
                assert.equal(links, 0);
                assert.equal(event.sender.listenerCount("did-start-navigation"), listeners);
                return;
            }
            if (mode === "deleted") fs.unlinkSync(file);
            await assert.rejects(fix(), { code: "CFW_SETTINGS_PERSIST_FAILED" });
            assert.equal(fs.existsSync(file), false);
            assert.equal(writes, 1);
            if (mode === "retry") {
                const alternate = path.join(root, "data");
                fs.mkdirSync(alternate);
                const request = { home, settings: {}, createOnly: true };
                for (const [sender, payload] of [
                    [{ ...event, senderFrame: {} }, request],
                    [{ ...event, sender: {} }, request],
                    [event, { ...request, home: alternate }]
                ])
                    assert.equal((await settingsHandler(sender, "settings-save", payload)).ok, false);
                assert.equal(fs.existsSync(path.join(alternate, "cfw-settings.yaml")), false);
            }
            if (mode === "earlier-navigation") event.sender.emit("did-start-navigation", {}, "", false, true);
            if (mode === "same-document") {
                event.sender.emit("did-start-navigation", {}, "", true, true);
                event.sender.emit("did-start-navigation", {}, "", false, false);
            }
            if (mode === "reload") {
                assert.equal(await load(), true);
                assert.equal(fs.existsSync(file), false);
                assert.equal(state.settings.randomMixedPort, undefined);
            }
            if (mode === "damaged") fs.writeFileSync(file, "broken: [");
            if (mode === "changed-home") {
                fs.renameSync(home, path.join(root, "original-home"));
                fs.mkdirSync(home);
            }
            if (cleanup || ["retry", "ordinary", "reload", "same-document"].includes(mode)) {
                const ordinary = mode === "ordinary" || mode === "cleanup-ordinary";
                if (ordinary) assert.equal(await patch({ showDelay: true }), true);
                assert.equal(await fix(), true);
                assert.equal(links, 1);
                assert.equal((await clients.settings.loadAsync(home)).randomMixedPort, false);
                if (mode === "cleanup-retired") return;
                assert.equal(await patch({ theme: 1 }), true);
                await owner.flush();
                const saved = await clients.settings.loadAsync(home, undefined, true);
                assert.equal(saved.randomMixedPort, false);
                assert.equal(saved.theme, 1);
                if (ordinary) assert.equal(saved.showDelay, true);
                assert.equal(links, 1);
                assert.equal(event.sender.listenerCount("did-start-navigation"), listeners);
                const leftovers = fs.readdirSync(home).filter((name) => name.endsWith(".tmp"));
                assert.equal(leftovers.length, Number(cleanup));
                if (mode === "cleanup-replaced")
                    assert.equal(fs.readFileSync(path.join(home, leftovers[0]), "utf8"), "other");
            } else {
                await assert.rejects(fix(), { code: "CFW_SETTINGS_PERSIST_FAILED" });
                assert.equal(state.settings.randomMixedPort, undefined);
                assert.equal(links, ["created-by-other", "rejected-link"].includes(mode) ? 1 : 0);
                if (mode === "created-by-other")
                    assert.equal(fs.readFileSync(file, "utf8"), "nested: { external: true }\n");
                else if (mode === "damaged") assert.equal(fs.readFileSync(file, "utf8"), "broken: [");
                else assert.equal(fs.existsSync(file), false);
                assert.equal(fs.readdirSync(home).filter((name) => name.endsWith(".tmp")).length, 0);
            }
            assert.ok(logs.every((entry) => !entry.includes(root) && !entry.includes("private")));
            assert.equal(event.sender.listenerCount("did-start-navigation"), listeners);
        });
});

test("only a refused publication of the original first preference file can be tried again", async (t) => {
    const {
        SettingsStateController
    } = require("../../main/src/renderer/features/application-state/settings-state-controller");
    for (const mode of [
        "denied",
        "busy",
        "link-denied",
        "lost",
        "lost-removed",
        "other-file",
        "retired",
        "changed-home",
        "temp-before",
        "temp-after",
        "unknown"
    ])
        await t.test(mode, async (t) => {
            let attempts = 0,
                links = 0,
                exchanged;
            function exchange(file) {
                fs.renameSync(file, file + ".owned");
                fs.writeFileSync(file, "external", { flag: "wx" });
                exchanged = file;
            }
            const denied = () => Object.assign(Error("private publication"), { code: "EACCES" });
            const io = {
                ...fs,
                promises: {
                    ...fs.promises,
                    async lstat(file, ...args) {
                        if (mode === "temp-before" && !exchanged && path.basename(file).startsWith(".cfw-settings."))
                            exchange(file);
                        return fs.promises.lstat(file, ...args);
                    },
                    async rename(from, to) {
                        if (++attempts > 1) return fs.promises.rename(from, to);
                        if (mode === "lost" || mode === "lost-removed") {
                            await fs.promises.rename(from, to);
                            if (mode === "lost-removed") fs.unlinkSync(to);
                        }
                        if (mode === "retired") event.sender.emit("did-start-navigation", {}, "", false, true);
                        if (mode === "other-file") fs.writeFileSync(to, "broken: [", { flag: "wx" });
                        if (mode === "temp-after") exchange(from);
                        if (mode === "busy") throw Object.assign(Error("busy"), { code: "EBUSY" });
                        if (mode === "unknown") throw Object.assign(Error("unknown"), { code: "EIO" });
                        throw denied();
                    },
                    async link(from, to) {
                        links++;
                        if (mode === "link-denied" && links === 1) throw denied();
                        return fs.promises.link(from, to);
                    }
                }
            };
            const { home, root, clients, event } = harness(t, io);
            const listeners = event.sender.listenerCount("did-start-navigation");
            const file = path.join(home, "cfw-settings.yaml");
            const state = { clashPath: home, settings: {} };
            const ctx = { state, commit: (_name, { obj }) => (state.settings = obj) };
            const owner = new SettingsStateController({ repository: clients.settings, clone: structuredClone });
            const fix = () => owner.run(ctx, "patch", { obj: { randomMixedPort: false } });
            const failed = { code: "CFW_SETTINGS_PERSIST_FAILED" };
            await owner.run(ctx, "load");
            if (mode === "lost") {
                assert.equal(await fix(), true);
                assert.equal((await clients.settings.loadAsync(home, undefined, true)).randomMixedPort, false);
                fs.unlinkSync(file);
                await assert.rejects(fix(), failed);
                assert.equal(links, 0);
            } else {
                await assert.rejects(fix(), failed);
                assert.equal(state.settings.randomMixedPort, undefined);
                if (mode === "changed-home") {
                    fs.renameSync(home, path.join(root, "old"));
                    fs.mkdirSync(home);
                }
                if (mode === "link-denied") await assert.rejects(fix(), failed);
                if (["denied", "busy", "link-denied"].includes(mode)) {
                    assert.equal(fs.existsSync(file), false);
                    assert.equal(await fix(), true);
                    assert.equal(links, mode === "link-denied" ? 2 : 1);
                    assert.equal(attempts, 1);
                    assert.equal(await owner.run(ctx, "patch", { obj: { theme: 1 } }), true);
                    const saved = await clients.settings.loadAsync(home, undefined, true);
                    assert.equal(saved.theme, 1);
                    assert.equal(saved.randomMixedPort, false);
                } else {
                    await assert.rejects(fix(), failed);
                    assert.equal(links, 0);
                    if (mode === "other-file") assert.equal(fs.readFileSync(file, "utf8"), "broken: [");
                    else assert.equal(fs.existsSync(file), false);
                    if (exchanged) assert.equal(fs.readFileSync(exchanged, "utf8"), "external");
                }
            }
            assert.equal(event.sender.listenerCount("did-start-navigation"), listeners);
        });
});

test("an edit based on missing preferences cannot replace a newly observed settings file", async (t) => {
    const {
        SettingsStateController
    } = require("../../main/src/renderer/features/application-state/settings-state-controller");
    const incoming = "proxyCore: clash\nnested: { external: true }\nrandomMixedPort: true\n";
    for (const mode of [
        "arrived",
        "during-read",
        "in-flight",
        "background-read",
        "parallel-reads",
        "parallel-load",
        "broken",
        "reload-broken",
        "removed",
        "port",
        "existing",
        "no-hardlinks",
        "new-home"
    ])
        await t.test(mode, async (t) => {
            let renames = 0,
                links = 0,
                opened = 0,
                checks = 0,
                release;
            const simultaneous = new Promise((resolve) => {
                release = resolve;
            });
            const io = {
                ...fs,
                promises: {
                    ...fs.promises,
                    async lstat(name, ...args) {
                        if (name === file) {
                            checks++;
                            if (mode === "during-read" && checks === 1)
                                fs.writeFileSync(file, incoming, { flag: "wx" });
                            if (mode === "parallel-load" && checks <= 2) {
                                if (checks === 2) release();
                                await simultaneous;
                            }
                        }
                        return fs.promises.lstat(name, ...args);
                    },
                    async open(name, ...args) {
                        if (path.basename(name).startsWith(".cfw-settings.") && ++opened === 1 && mode === "in-flight")
                            fs.writeFileSync(file, incoming, { flag: "wx" });
                        return fs.promises.open(name, ...args);
                    },
                    async link() {
                        links++;
                        throw Object.assign(Error("unsupported volume"), { code: "ENOTSUP" });
                    },
                    async rename(from, to) {
                        renames++;
                        return fs.promises.rename(from, to);
                    }
                }
            };
            const { root, home, settings, clients, event } = harness(t, io);
            const file = path.join(home, "cfw-settings.yaml");
            const other = mode.endsWith("broken") ? "broken: [" : incoming;
            if (mode === "existing") fs.writeFileSync(file, incoming);
            const state = { clashPath: home, settings: {} };
            const ctx = { state, commit: (_name, { obj }) => (state.settings = obj) };
            const owner = new SettingsStateController({ repository: clients.settings, clone: structuredClone });
            const load = () => owner.run(ctx, "load");
            const patch = (obj = { showDelay: true }) => owner.run(ctx, "patch", { obj });
            const listeners = event.sender.listenerCount("did-start-navigation");
            if (mode === "parallel-load") await Promise.all([settings.loadAsync(home), load()]);
            else await load();
            const failed = { code: "CFW_SETTINGS_PERSIST_FAILED" };
            if (!["no-hardlinks", "existing"].includes(mode)) {
                if (mode === "new-home") {
                    fs.renameSync(home, path.join(root, "old-home"));
                    fs.mkdirSync(home);
                } else if (mode !== "in-flight" && mode !== "during-read")
                    fs.writeFileSync(file, other, { flag: "wx" });
                if (mode === "background-read") assert.equal((await settings.loadAsync(home)).proxyCore, "clash");
                if (mode === "parallel-reads") {
                    const pair = await Promise.all([settings.loadAsync(home), settings.loadAsync(home)]);
                    assert.ok(pair.every((value) => value.proxyCore === "clash"));
                }
                if (mode === "reload-broken") await assert.rejects(load(), failed);
                await assert.rejects(mode === "port" ? patch({ randomMixedPort: false }) : patch(), failed);
                assert.equal(renames, 0);
                assert.equal(links, 0);
                assert.equal(state.settings.proxyCore, "mihomo");
                assert.equal(
                    fs.readdirSync(home).some((f) => f.endsWith(".tmp")),
                    false
                );
                if (mode === "removed") fs.unlinkSync(file);
                if (mode !== "port") {
                    // Helpers read the same repository. A background read cannot
                    // confirm which preferences the dashboard is actually editing.
                    await settings.loadAsync(home);
                    await assert.rejects(patch(), failed);
                    if (mode === "removed" || mode === "new-home") {
                        await assert.rejects(load(), failed);
                        assert.equal(fs.existsSync(file), false);
                        return;
                    }
                    assert.equal(fs.readFileSync(file, "utf8"), other);
                    if (mode.endsWith("broken")) {
                        await assert.rejects(load(), failed);
                        await assert.rejects(patch(), failed);
                        assert.equal(fs.readFileSync(file, "utf8"), other);
                        fs.writeFileSync(file, incoming);
                    }
                    assert.equal(await load(), true);
                    assert.equal(state.settings.proxyCore, "clash");
                }
            }
            assert.equal(await patch(mode === "port" ? { randomMixedPort: false } : undefined), true);
            assert.equal(links, 0);
            assert.equal(renames, 1);
            assert.equal(event.sender.listenerCount("did-start-navigation"), listeners);
            const saved = yaml.parse(fs.readFileSync(file, "utf8"));
            if (mode !== "no-hardlinks") {
                assert.equal(saved.proxyCore, "clash");
                assert.equal(saved.nested.external, true);
            }
            if (mode === "port") {
                assert.equal(saved.randomMixedPort, false);
                assert.equal(state.settings.proxyCore, "mihomo");
            } else assert.equal(saved.showDelay, true);
        });
});

test("a new dashboard can start the core after a full reload before the first settings edit", async (t) => {
    const {
        SettingsStateController
    } = require("../../main/src/renderer/features/application-state/settings-state-controller");
    const { HomeStartupController } = require("../../main/src/renderer/features/home/startup-controller");
    const { HomeStartupEnvironment } = require("../../main/src/renderer/features/home/startup-environment");
    for (const mode of ["missing", "existing", "arrived"])
        await t.test(mode, async (t) => {
            const { root, home, clients, settingsHandler, event } = harness(t);
            const file = path.join(home, "cfw-settings.yaml");
            const older = "proxyCore: clash\nnested: { prior: true }\n";
            if (mode === "existing") fs.writeFileSync(file, older);
            const starts = [];
            async function start(repository) {
                const settings = new SettingsStateController({ repository, clone: structuredClone });
                const state = { clashPath: home, settings: {}, devMode: true };
                const context = { state, commit: (_, { obj }) => (state.settings = obj) };
                const env = new HomeStartupEnvironment({
                    ipc: {
                        invoke: async (_channel, op) => (op === "getPath" ? root : { portableDataExists: false }),
                        send() {}
                    },
                    state: { read: () => state, paths: (_, dir) => assert.equal(dir, home), profiles() {}, local() {} },
                    configuration: {
                        initialize: async () => {},
                        loadConfiguration: async () => {},
                        loadSettings: () => settings.run(context, "load")
                    },
                    services: { serviceStatus: async () => "local" },
                    platform: { join: path.join, isMac: () => false, isWindows: () => false, lightweight: () => false }
                });
                const startup = new HomeStartupController({
                    state: { stopping: () => false, initializing: () => false },
                    desktop: { bind() {} },
                    environment: {
                        prepareDesktop: async () => true,
                        prepareConfiguration: () => env.prepareConfiguration()
                    },
                    core: {
                        poll() {},
                        publishController: async () => {},
                        start: async () => {
                            starts.push(state.settings.proxyCore);
                            startup.dispose();
                        }
                    }
                });
                await startup.run();
                return () => settings.run(context, "patch", { obj: { theme: 1 } });
            }
            const oldEdit = await start(clients.settings);
            event.sender.emit("did-start-navigation", {}, "", false, true);
            event.sender.mainFrame = {};
            if (mode === "arrived") fs.writeFileSync(file, older, { flag: "wx" });
            const fresh = createRepositoryClients({
                getHome: () => home,
                ipcRenderer: {
                    invoke: (_channel, op, payload) =>
                        settingsHandler({ sender: event.sender, senderFrame: event.sender.mainFrame }, op, payload)
                }
            });
            const edit = await start(fresh.settings);
            assert.deepEqual(starts, [
                mode === "existing" ? "clash" : "mihomo",
                mode === "missing" ? "mihomo" : "clash"
            ]);
            await assert.rejects(oldEdit(), { code: "CFW_SETTINGS_PERSIST_FAILED" });
            await assert.rejects(fresh.settings.saveAsync(home, { theme: 0 }, true));
            assert.equal(fs.existsSync(file), mode !== "missing");
            assert.equal(await edit(), true);
            const saved = yaml.parse(fs.readFileSync(file, "utf8"));
            assert.equal(saved.theme, 1);
            if (mode !== "missing") assert.equal(saved.nested.prior, true);
        });
});

test("a creation condition cannot create a preference file without a verified interrupted startup", async (t) => {
    const { clients, settingsHandler, event, home, root } = harness(t);
    const alternate = path.join(root, "data");
    fs.mkdirSync(alternate);
    const request = { home, settings: { theme: 1 }, createOnly: true };
    const save = (payload) => settingsHandler(event, "settings-save", payload);
    for (const item of [request, { ...request, createOnly: "yes" }, { ...request, home: root }])
        assert.equal((await save(item)).ok, false);
    await clients.settings.loadAsync(home);
    for (const item of [request, { ...request, home: alternate }]) assert.equal((await save(item)).ok, false);
    for (const directory of [alternate, home])
        assert.equal(fs.existsSync(path.join(directory, "cfw-settings.yaml")), false);
});

test("log retention follows the authorized home and changes only after confirmed preference writes", async (t) => {
    const changes = [];
    let fail = false;
    const storage = {
        ...fs,
        promises: {
            ...fs.promises,
            async rename(from, to) {
                if (fail) throw Error("fixture write error");
                return fs.promises.rename(from, to);
            }
        }
    };
    const { clients, home, settingsHandler, event, root } = harness(t, storage, false, {
        onLogRetention: (directory, days) => changes.push([directory, days])
    });
    const realHome = fs.realpathSync(home);
    fs.writeFileSync(path.join(home, "cfw-settings.yaml"), "proxyCore: clash\nlogRetentionDays: 30\n");
    const saved = await clients.settings.loadAsync(home);
    assert.deepEqual(changes, [[realHome, 30]]);
    fail = true;
    await assert.rejects(() => clients.settings.saveAsync(home, { ...saved, logRetentionDays: 1 }));
    await settingsHandler(event, "settings-load", { home, requireReadable: true });
    await settingsHandler(event, "settings-save", { home: root, settings: { logRetentionDays: 1 } });
    assert.deepEqual(changes, [[realHome, 30]]);
    fail = false;
    await clients.settings.saveAsync(home, { ...saved, logRetentionDays: 3 });
    assert.deepEqual(changes, [
        [realHome, 30],
        [realHome, 3]
    ]);
    const reloaded = await clients.settings.loadAsync(home);
    assert.equal(reloaded.logRetentionDays, 3);
    assert.equal(reloaded.proxyCore, "clash");
});

test("verified first-run defaults enable retention, but unreadable or malformed preferences cannot shorten it", async (t) => {
    const changes = [];
    let unavailable = false;
    const { clients, home } = harness(
        t,
        {
            ...fs,
            promises: {
                ...fs.promises,
                async readFile(...args) {
                    if (unavailable) throw Object.assign(Error("fixture busy"), { code: "EBUSY" });
                    return fs.promises.readFile(...args);
                }
            }
        },
        false,
        { onLogRetention: (_home, days) => changes.push(days) }
    );
    assert.equal((await clients.settings.loadAsync(home)).logRetentionDays, 7);
    await clients.settings.saveAsync(home, { logRetentionDays: 30 });
    unavailable = true;
    assert.equal((await clients.settings.loadAsync(home)).logRetentionDays, 7);
    unavailable = false;
    const file = path.join(home, "cfw-settings.yaml");
    fs.writeFileSync(file, "logRetentionDays: [\n");
    assert.equal((await clients.settings.loadAsync(home)).logRetentionDays, 7);
    assert.deepEqual(changes, [7, 30]);
    fs.writeFileSync(file, "logRetentionDays: 21\n");
    assert.equal((await clients.settings.loadAsync(home)).logRetentionDays, 21);
    assert.deepEqual(changes, [7, 30, 21]);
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
        concurrentLookups = 0,
        publishing = false,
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
            realpath(file) {
                if (publishing && path.basename(String(file)) === "1.yml") concurrentLookups++;
                return fs.promises.realpath(file);
            },
            async rename(from, to) {
                if (hold && path.basename(to) === "1.yml") {
                    hold = false;
                    publishing = true;
                    entered();
                    await gate;
                    publishing = false;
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
    assert.equal(concurrentLookups, 0, "on Windows a realpath lookup can deny replacement of the open target");
});

for (const redirected of [false, true]) {
    test(`a queued profile read rechecks its path after a denied write, redirect=${redirected}`, async (t) => {
        let complete,
            entered,
            attempts = 0,
            denied = false;
        const gate = new Promise((resolve) => {
            complete = resolve;
        });
        const started = new Promise((resolve) => {
            entered = resolve;
        });
        const host = harness(t, {
            ...fs,
            promises: {
                ...fs.promises,
                realpath(file) {
                    if (denied && redirected && path.basename(String(file)) === "1.yml")
                        return Promise.resolve(path.join(host.root, "redirected.yml"));
                    return fs.promises.realpath(file);
                },
                async rename(from, to) {
                    if (path.basename(to) !== "1.yml") return fs.promises.rename(from, to);
                    attempts++;
                    entered();
                    await gate;
                    denied = true;
                    throw Object.assign(Error("denied"), { code: "EPERM" });
                }
            }
        });
        const folder = path.join(host.home, "profiles");
        const { profiles } = host.clients;
        await profiles.initialize(folder);
        await profiles.saveAsync(folder, { files: [{ time: "1.yml" }, { time: "2.yml" }], index: 0 });
        fs.writeFileSync(path.join(folder, "1.yml"), "initial");
        fs.writeFileSync(path.join(folder, "2.yml"), "independent");
        const write = assert.rejects(profiles.writeProfile(folder, "1.yml", "new"), /Profile file operation failed/);
        await started;
        const read = profiles.readProfile(folder, "1.yml");
        assert.equal(await profiles.readProfile(folder, "2.yml"), "independent");
        complete();
        await write;
        assert.equal(attempts, 1, "an actual denial is not retried");
        if (redirected) await assert.rejects(read, /Profile file operation failed/);
        else assert.equal(await read, "initial");
        assert.equal(fs.readFileSync(path.join(folder, "1.yml"), "utf8"), "initial");
    });
}
for (const change of ["removed", "directory", "document"]) {
    test(`a queued read cannot use a profile whose authorization changed: ${change}`, async (t) => {
        let release,
            entered,
            reads = 0;
        const gate = new Promise((resolve) => {
            release = resolve;
        });
        const started = new Promise((resolve) => {
            entered = resolve;
        });
        const host = harness(t, {
            ...fs,
            promises: {
                ...fs.promises,
                readFile(file, ...args) {
                    if (path.basename(String(file)) === "1.yml") reads++;
                    return fs.promises.readFile(file, ...args);
                },
                async rename(from, to) {
                    if (path.basename(to) === "1.yml") {
                        entered();
                        await gate;
                    }
                    return fs.promises.rename(from, to);
                }
            }
        });
        const folder = path.join(host.home, "profiles");
        const { profiles } = host.clients;
        await profiles.initialize(folder);
        await profiles.saveAsync(folder, { files: [{ time: "1.yml" }, { time: "2.yml" }], index: 0 });
        fs.writeFileSync(path.join(folder, "1.yml"), "initial");
        fs.writeFileSync(path.join(folder, "2.yml"), "independent");
        const write = profiles.writeProfile(folder, "1.yml", "accepted");
        await started;
        const read = profiles.readProfile(folder, "1.yml");
        assert.equal(await profiles.readProfile(folder, "2.yml"), "independent");
        if (change === "removed") await profiles.saveAsync(folder, { files: [{ time: "2.yml" }], index: 0 });
        if (change === "directory")
            await host.clients.settings.saveAsync(host.home, { profilePath: path.join(host.root, "new") });
        if (change === "document") host.event.sender.emit("did-start-navigation", {}, "file:///dashboard", false, true);
        release();
        await write;
        await assert.rejects(read, /Profile file operation failed/);
        assert.equal(reads, 0);
        assert.equal(fs.readFileSync(path.join(folder, "1.yml"), "utf8"), "accepted");
    });
}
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
