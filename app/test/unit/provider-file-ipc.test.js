"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const {
    ProviderPathPolicy,
    registerProviderFileIpc
} = require("../../main/src/main/features/providers/register-provider-file-ipc");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");

function harness(t, getLanguage, filesystem = fs, selectDialog) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-provider-file-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const home = path.join(root, ".config", "clash"),
        hash = "a".repeat(32);
    const target = path.join(home, "providers", "proxy", `${hash}.yaml`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, "proxies: []");
    const owner = Object.assign(new EventEmitter(), { mainFrame: {} }),
        providers = { "proxy-providers": { cached: { path: `./providers/proxy/${hash}.yaml` } } };
    const calls = [];
    const dialogs = [];
    let handler,
        selected = [];
    registerProviderFileIpc({
        ipcMain: {
            handle(channel, callback) {
                assert.equal(channel, "provider-file");
                handler = callback;
            }
        },
        app: { getPath: (name) => (name === "home" ? root : path.join(root, "app.exe")) },
        getMainWindow: () => ({ webContents: owner }),
        fs: filesystem,
        path,
        platform: "linux",
        getProviders: () => providers,
        getLanguage,
        dialog: {
            async showOpenDialog(_window, options) {
                calls.push("dialog");
                dialogs.push(options);
                return selectDialog
                    ? selectDialog(_window, options, selected)
                    : { canceled: selected.length === 0, filePaths: selected };
            }
        },
        shell: { openPath: (file) => calls.push(file), showItemInFolder: (file) => calls.push(file) }
    });
    const event = { sender: owner, senderFrame: owner.mainFrame };
    return {
        root,
        home,
        target,
        hash,
        calls,
        dialogs,
        providers,
        handler,
        event,
        select: (files) => {
            selected = files;
        }
    };
}

test("a provider refresh or another editor cannot be overwritten by an old text draft", async (t) => {
    const host = harness(t);
    if (!globalThis.crypto) globalThis.crypto = require("node:crypto").webcrypto;
    const { createProviderFileClient } = require("../../main/src/renderer/core/native/provider-file-client");
    const { assertIpcMessage } = require("../../main/src/shared/core/ipc/contracts");
    const client = createProviderFileClient({
        ipcRenderer: {
            invoke: (channel, ...args) => {
                assertIpcMessage(channel, "invoke", args);
                return host.handler(host.event, ...args);
            }
        },
        getHome: () => host.home
    });
    const original = await client.read("proxy", "cached");
    fs.writeFileSync(host.target, "proxies: [refreshed]");
    await assert.rejects(client.write("proxy", "cached", "old draft", original), /Provider file operation failed/);
    const refreshed = await client.read("proxy", "cached");
    assert.equal(refreshed, "proxies: [refreshed]");
    await client.write("proxy", "cached", "proxies: [new]", refreshed);
    assert.equal(fs.readFileSync(host.target, "utf8"), "proxies: [new]");
    await assert.rejects(client.write("proxy", "cached", "other draft", refreshed));
    assert.equal(fs.readFileSync(host.target, "utf8"), "proxies: [new]");
    assert.deepEqual(fs.readdirSync(path.dirname(host.target)), [path.basename(host.target)]);
});

test("provider files resolve active names and fixed hashes without accepting caller paths", async (t) => {
    const host = harness(t),
        request = { home: host.home, kind: "proxy", name: "cached", path: "unrelated" };
    assert.deepEqual(await host.handler(host.event, "read", request), { ok: true, value: "proxies: []" });
    assert.equal((await host.handler(host.event, "write", { ...request, source: "proxies: [one]" })).ok, true);
    assert.equal(fs.readFileSync(host.target, "utf8"), "proxies: [one]");
    assert.equal((await host.handler(host.event, "find-cache", { home: host.home, hash: host.hash })).value, "proxy");
    await host.handler(host.event, "reveal-cache", { home: host.home, hash: host.hash });
    assert.equal(host.calls.at(-1), host.target);
    for (const [event, invalid] of [
        [{ ...host.event, senderFrame: {} }, request],
        [host.event, { ...request, name: "unknown" }],
        [host.event, { ...request, kind: "../" }],
        [host.event, { ...request, home: host.root }]
    ]) {
        assert.equal((await host.handler(event, "read", invalid)).ok, false);
    }
    assert.equal((await host.handler(host.event, "find-cache", { home: host.home, hash: "../" })).ok, false);
});

test("a file provider outside the fixed cache requires a matching native selection", async (t) => {
    const host = harness(t),
        outside = path.join(host.root, "local.yaml");
    fs.writeFileSync(outside, "local");
    host.providers["proxy-providers"].local = { path: outside };
    const request = { home: host.home, kind: "proxy", name: "local" };
    assert.equal((await host.handler(host.event, "read", request)).ok, false);
    host.select([host.target]);
    assert.equal((await host.handler(host.event, "read", request)).ok, false);
    host.select([outside]);
    assert.equal((await host.handler(host.event, "read", request)).value, "local");
    host.select([]);
    host.event.sender.emit("did-start-navigation", {}, "file:///fixture#/proxies", true, true);
    assert.equal((await host.handler(host.event, "write", { ...request, source: "updated" })).ok, true);
    assert.equal(fs.readFileSync(outside, "utf8"), "updated");
    assert.equal(host.calls.filter((value) => value === "dialog").length, 3);
    host.event.sender.emit("did-start-navigation", {}, "file:///fixture", false, true);
    assert.equal((await host.handler(host.event, "read", request)).ok, false);
    assert.equal(
        host.calls.filter((value) => value === "dialog").length,
        4,
        "a replaced document must obtain fresh native consent"
    );
});

test("provider file consent title and open button follow the app language without granting access on cancel", async (t) => {
    let language = 0;
    const labels = createTranslator(() => language),
        host = harness(t, () => labels);
    const file = path.join(host.root, "local.yaml");
    fs.writeFileSync(file, "local");
    host.providers["proxy-providers"].local = { path: file };
    for (language of [0, 1, 0]) {
        assert.equal(
            (await host.handler(host.event, "read", { home: host.home, kind: "proxy", name: "local" })).ok,
            false
        );
        assert.equal(host.dialogs.at(-1).title, labels.selectProviderFile());
        assert.equal(host.dialogs.at(-1).buttonLabel, labels.open());
        assert.equal(host.dialogs.at(-1).defaultPath, file);
    }
});

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

test("provider IO is asynchronous and serializes durable writes before subsequent reads", async (t) => {
    const entered = deferred(),
        gate = deferred();
    let writes = 0,
        fail = false;
    const forbid = () => {
        throw Error("synchronous provider IO must not run");
    };
    const filesystem = {
        ...fs,
        realpathSync: forbid,
        existsSync: forbid,
        statSync: forbid,
        readFileSync: forbid,
        writeFileSync: forbid,
        renameSync: forbid,
        promises: {
            ...fs.promises,
            async rename(from, to) {
                if (++writes === 1) {
                    entered.resolve();
                    await gate.promise;
                }
                if (fail) throw Error("synthetic private source in write failure");
                return fs.promises.rename(from, to);
            }
        }
    };
    const host = harness(t, undefined, filesystem),
        request = { home: host.home, kind: "proxy", name: "cached" };
    const first = host.handler(host.event, "write", { ...request, source: "first source" });
    const last = host.handler(host.event, "write", { ...request, source: "last source" });
    const read = host.handler(host.event, "read", request);
    await entered.promise;
    assert.equal(fs.readFileSync(host.target, "utf8"), "proxies: []");
    assert.equal(writes, 1);
    gate.resolve();
    assert.equal((await first).ok, true);
    assert.equal((await last).ok, true);
    assert.equal((await read).value, "last source");
    fail = true;
    assert.deepEqual(await host.handler(host.event, "write", { ...request, source: "rejected source" }), {
        ok: false,
        error: "Provider file operation failed"
    });
    assert.equal(fs.readFileSync(host.target, "utf8"), "last source");
    fail = false;
    assert.equal((await host.handler(host.event, "write", { ...request, source: "recovered source" })).ok, true);
    assert.equal(fs.readFileSync(host.target, "utf8"), "recovered source");
    assert.deepEqual(fs.readdirSync(path.dirname(host.target)), [`${host.hash}.yaml`]);
});

test("a provider changed during native consent cannot use or retain the old file grant", async (t) => {
    const entered = deferred(),
        gate = deferred();
    let prompts = 0;
    const host = harness(t, undefined, fs, async (_window, _options, selected) => {
        if (++prompts === 1) {
            entered.resolve();
            await gate.promise;
        }
        return { canceled: false, filePaths: selected };
    });
    const firstFile = path.join(host.root, "first-local.yml"),
        nextFile = path.join(host.root, "next-local.yml");
    fs.writeFileSync(firstFile, "first document");
    fs.writeFileSync(nextFile, "next document");
    host.providers["proxy-providers"].local = { path: firstFile };
    host.select([firstFile]);
    const request = { home: host.home, kind: "proxy", name: "local", source: "must not overwrite retired provider" };
    const writing = host.handler(host.event, "write", request);
    await entered.promise;
    host.providers["proxy-providers"].local = { path: nextFile };
    gate.resolve();
    assert.equal((await writing).ok, false);
    assert.equal(fs.readFileSync(firstFile, "utf8"), "first document");
    assert.equal(fs.readFileSync(nextFile, "utf8"), "next document");
    host.providers["proxy-providers"].local = { path: firstFile };
    assert.equal((await host.handler(host.event, "read", request)).value, "first document");
    assert.equal(prompts, 2);
});

for (const replacement of ["frame", "document"])
    test(`provider consent rechecks the dashboard ${replacement} before granting or writing`, async (t) => {
        const entered = deferred(),
            gate = deferred();
        const host = harness(t, undefined, fs, async (_window, _options, selected) => {
            entered.resolve();
            await gate.promise;
            return { canceled: false, filePaths: selected };
        });
        const file = path.join(host.root, "local.yml");
        fs.writeFileSync(file, "preserved");
        host.providers["proxy-providers"].local = { path: file };
        host.select([file]);
        const writing = host.handler(host.event, "write", {
            home: host.home,
            kind: "proxy",
            name: "local",
            source: "unconfirmed"
        });
        await entered.promise;
        if (replacement === "frame") host.event.sender.mainFrame = {};
        else host.event.sender.emit("did-start-navigation", {}, "file:///fixture", false, true);
        gate.resolve();
        assert.equal((await writing).ok, false);
        assert.equal(fs.readFileSync(file, "utf8"), "preserved");
    });

test("Windows canonical provider checks retain legacy short-path spelling through asynchronous realpath", async () => {
    const windowsPath = path.win32,
        short = "C:\\PROGRA~1\\Provider\\local.yml";
    let callbacks = 0;
    const policy = new ProviderPathPolicy({
        path: windowsPath,
        platform: "win32",
        app: { getPath: (name) => (name === "home" ? "C:\\Users\\Fixture" : "C:\\app\\app.exe") },
        fs: {
            realpath(file, callback) {
                callbacks++;
                queueMicrotask(() => callback(null, file));
            },
            promises: {
                realpath() {
                    throw Error("must preserve legacy spelling");
                },
                stat: async () => ({ isFile: () => true })
            }
        }
    });
    assert.equal(await policy.localFile(short), short);
    assert.equal(callbacks, 1);
});

test("digit-containing cache hashes stay inside the automatic cache namespace", async (t) => {
    const host = harness(t),
        hash = "0123456789abcdef".repeat(2),
        file = path.join(path.dirname(host.target), `${hash}.yaml`);
    fs.writeFileSync(file, "numeric cache identity");
    host.providers["proxy-providers"].cached = { path: `./providers/proxy/${hash}.yaml` };
    assert.equal(
        (await host.handler(host.event, "read", { home: host.home, kind: "proxy", name: "cached" })).value,
        "numeric cache identity"
    );
    assert.equal((await host.handler(host.event, "find-cache", { home: host.home, hash })).value, "proxy");
    assert.equal(host.dialogs.length, 0);
});

test("a cache reveal delayed by metadata cannot outlive its authorized main frame", async (t) => {
    const entered = deferred(),
        gate = deferred();
    const host = harness(t, undefined, {
        ...fs,
        promises: {
            ...fs.promises,
            async realpath(file) {
                if (path.basename(file) === `${"a".repeat(32)}.yaml`) {
                    entered.resolve();
                    await gate.promise;
                }
                return fs.promises.realpath(file);
            }
        }
    });
    const revealing = host.handler(host.event, "reveal-cache", { home: host.home, hash: host.hash });
    await entered.promise;
    host.event.sender.mainFrame = {};
    gate.resolve();
    assert.equal((await revealing).ok, false);
    assert.deepEqual(host.calls, []);
});

test("MRS local files, hashed HTTP caches and aliases never enter text or external edit operations", async (t) => {
    const host = harness(t);
    const cached = `providers/rule/${host.hash}.yaml`;
    const bytes = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0, 0xff]);
    const rules = {
        local: { type: "file", path: "local.data", format: "mrs" },
        remote: { type: "http", path: cached, format: "MRS" },
        alias: { type: "file", path: "./" + cached },
        inherited: { path: "inherited", "<<": [{ format: "mrs" }, { format: "text" }] }
    };
    host.providers["rule-providers"] = rules;
    for (const [name, provider] of Object.entries(rules)) {
        const file = path.join(host.home, provider.path);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, bytes);
        host.select([file]);
        const request = { home: host.home, kind: "rule", name, format: "yaml", source: "payload: []" };
        for (const operation of ["read", "write", "open"]) {
            assert.equal((await host.handler(host.event, operation, request)).ok, false, `${operation} ${name}`);
            assert.deepEqual(fs.readFileSync(file), bytes);
        }
    }
    assert.deepEqual(host.calls, []);
    assert.equal(
        (await host.handler(host.event, "reveal", { home: host.home, kind: "rule", name: "remote" })).ok,
        true
    );
    assert.deepEqual(host.calls, [path.join(host.home, cached)]);
});

test("stale format metadata cannot overwrite an MRS cache even through a different provider kind", async (t) => {
    const host = harness(t);
    const bytes = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 1, 2, 3]);
    fs.writeFileSync(host.target, bytes);
    const request = { home: host.home, kind: "proxy", name: "cached", source: "not binary" };
    for (const operation of ["read", "write", "open"]) {
        assert.equal((await host.handler(host.event, operation, request)).ok, false);
        assert.deepEqual(fs.readFileSync(host.target), bytes);
    }
});

test("a provider read inspects the same bytes it decodes and rechecks the active format at completion", async (t) => {
    for (const stale of [true, false]) {
        let opened = 0;
        const host = harness(t, undefined, {
            ...fs,
            promises: {
                ...fs.promises,
                async open(...args) {
                    opened++;
                    const handle = await fs.promises.open(...args);
                    const read = handle.read.bind(handle);
                    handle.read = async (...options) => {
                        const result = await read(...options);
                        if (stale) host.providers["rule-providers"] = { binary: { format: "mrs", path: host.target } };
                        return result;
                    };
                    return handle;
                }
            }
        });
        if (!stale) fs.writeFileSync(host.target, Buffer.from([0x28, 0xb5, 0x2f, 0xfd]));
        const response = await host.handler(host.event, "read", { home: host.home, kind: "proxy", name: "cached" });
        assert.equal(opened, 1);
        assert.equal(response.ok, false);
        assert.equal(response.value, undefined);
    }
});

test("switching the same provider path to MRS during consent blocks publication", async (t) => {
    const host = harness(t, undefined, fs, async (_window, options) => {
        host.providers["rule-providers"].one.format = "mrs";
        return { canceled: false, filePaths: [options.defaultPath] };
    });
    const file = path.join(host.home, "rules.data");
    fs.writeFileSync(file, "before");
    host.providers["rule-providers"] = { one: { path: "rules.data", format: "yaml" } };
    const request = { home: host.home, kind: "rule", name: "one", source: "after" };
    assert.equal((await host.handler(host.event, "write", request)).ok, false);
    assert.equal(fs.readFileSync(file, "utf8"), "before");
});
