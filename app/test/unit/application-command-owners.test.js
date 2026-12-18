"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const {
    LoginItemRuntime,
    AutostartEntryPolicy
} = require("../../main/src/main/features/application/login-item-runtime");
const { registerApplicationIpc } = require("../../main/src/main/features/application/register-application-ipc");

function deferred() {
    let resolve, reject;
    const promise = new Promise((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
}
function temporary(t) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-app-commands-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    return root;
}
function asynchronousFs(promises = fs.promises) {
    return new Proxy(fs, {
        get(target, key) {
            if (typeof key === "string" && key.endsWith("Sync"))
                return () => {
                    throw Error(`Unexpected synchronous IO: ${key}`);
                };
            return key === "promises" ? promises : Reflect.get(target, key);
        }
    });
}

test("Linux login intent waits for a durable file and rapid disable runs after that write", async (t) => {
    const root = temporary(t),
        opened = deferred(),
        release = deferred();
    const file = path.join(root, ".config", "autostart", "cfw.desktop");
    const asyncFs = asynchronousFs({
        ...fs.promises,
        async open(...args) {
            opened.resolve();
            await release.promise;
            return fs.promises.open(...args);
        }
    });
    const runtime = new LoginItemRuntime({
        fs: asyncFs,
        path,
        platform: "linux",
        app: {
            getPath: (name) => (name === "exe" ? path.join(root, "cfw") : root),
            getVersion: () => "1.0",
            setLoginItemSettings() {
                assert.fail("No real native login calls");
            }
        }
    });
    let saved = false;
    const enabled = runtime.set(true).then(() => {
        saved = true;
    });
    const disabled = runtime.set(false);
    await opened.promise;
    assert.equal(saved, false);
    assert.equal(fs.existsSync(file), false);
    release.resolve();
    await enabled;
    await disabled;
    assert.equal(fs.existsSync(file), false);
    await runtime.set(true);
    assert.match(await fs.promises.readFile(file, "utf8"), /Exec=".+cfw"\n/);
    if (process.platform !== "win32") assert.equal((await fs.promises.stat(file)).mode & 0o777, 0o600);
    await runtime.set(false);
    await runtime.set(false);
});

test("a rejected autostart rename preserves the prior entry and a later intent can retry", async (t) => {
    const root = temporary(t),
        folder = path.join(root, ".config", "autostart"),
        file = path.join(folder, "cfw.desktop");
    await fs.promises.mkdir(folder, { recursive: true });
    await fs.promises.writeFile(file, "prior saved entry");
    let fail = true;
    const runtime = new LoginItemRuntime({
        fs: asynchronousFs({
            ...fs.promises,
            async rename(...args) {
                if (fail) throw Error("fixture rejected rename");
                return fs.promises.rename(...args);
            }
        }),
        path,
        platform: "linux",
        app: {
            getPath: (name) => (name === "exe" ? path.join(root, "cfw") : root),
            getVersion: () => "1.0",
            setLoginItemSettings() {}
        }
    });
    await assert.rejects(runtime.set(true), /rejected rename/);
    assert.equal(await fs.promises.readFile(file, "utf8"), "prior saved entry");
    assert.deepEqual(await fs.promises.readdir(folder), ["cfw.desktop"]);
    fail = false;
    await runtime.set(true);
    assert.match(await fs.promises.readFile(file, "utf8"), /\[Desktop Entry\]/);
});

test("autostart metadata rejects control lines and escapes executable metacharacters", () => {
    const policy = new AutostartEntryPolicy();
    const content = policy.content('/fixture/space "$`\\%.app', "1.0");
    assert.ok(content.includes('Exec="/fixture/space \\"\\$\\`\\\\%%.app"'));
    assert.throws(() => policy.content("/fixture\nExec=other", "1.0"), /metadata/);
    assert.throws(() => policy.content("/fixture", "1\nExec=other"), /metadata/);
});

function commands(t, options = {}) {
    const root = temporary(t),
        calls = [],
        handlers = {},
        frame = {},
        webContents = { mainFrame: frame };
    const app = {
        isPackaged: true,
        getPath: (name) => (name === "exe" ? path.join(root, "fixture.exe") : root),
        getVersion: () => "1.0",
        getName: () => "Fixture",
        getAppPath: () => root,
        setLoginItemSettings: (value) => calls.push(["login", value]),
        relaunch: () => calls.push(["relaunch"]),
        exit: (code) => calls.push(["exit", code]),
        quit: () => calls.push(["quit"])
    };
    registerApplicationIpc({
        app,
        ipcMain: {
            handle(channel, listener) {
                handlers[channel] = listener;
            },
            on(channel, listener) {
                handlers[channel] = listener;
            }
        },
        getMainWindow: () => ({ webContents, isMaximized: () => true, unmaximize: () => calls.push(["unmaximize"]) }),
        fs: options.fs || asynchronousFs(),
        path,
        os: { release: () => "fixture-release" },
        platform: "win32",
        arch: "fixture-arch",
        stopCore: options.stopCore,
        preserveServiceOnQuit: () => calls.push(["preserve"])
    });
    const event = { sender: webContents, senderFrame: frame };
    return {
        root,
        app,
        calls,
        handlers,
        event,
        invoke(operation, ...args) {
            return handlers.app(event, operation, ...args);
        },
        cleanup(mode) {
            return handlers["cleanup-done"](event, mode);
        }
    };
}

test("runtime metadata waits for asynchronous access and reports only fixed host fields", async (t) => {
    const access = deferred();
    let file;
    const f = commands(t, {
        fs: asynchronousFs({
            ...fs.promises,
            async access(value) {
                file = value;
                await access.promise;
            }
        })
    });
    let settled = false;
    const pending = f.invoke("getRuntimeInfo").then((value) => {
        settled = true;
        return value;
    });
    await Promise.resolve();
    assert.equal(settled, false);
    assert.equal(file, path.join(f.root, "data"));
    access.resolve();
    assert.deepEqual(await pending, {
        platform: "win32",
        arch: "fixture-arch",
        release: "fixture-release",
        portableDataExists: true
    });
});

test("absent portable metadata reports false and subframes cannot trigger host IO", async (t) => {
    const f = commands(t);
    assert.equal((await f.invoke("getRuntimeInfo")).portableDataExists, false);
    assert.throws(() => f.handlers.app({ ...f.event, senderFrame: {} }, "getRuntimeInfo"), /sender/);
    assert.throws(() => f.invoke("getPath", "desktop"), /Unsupported application path/);
    await f.invoke("setLoginItemSettings", { openAtLogin: true, path: "untrusted.exe", args: ["ignored"] });
    assert.deepEqual(f.calls.at(-1), ["login", { openAtLogin: true }]);
});

test("repeated explicit exit joins one core cleanup and cannot change its exit code", async (t) => {
    const stop = deferred();
    let stops = 0;
    const f = commands(t, {
        stopCore() {
            stops++;
            return stop.promise;
        }
    });
    const first = f.invoke("exit", 7);
    assert.equal(f.invoke("exit", 7), first);
    assert.equal(stops, 1);
    assert.throws(() => f.invoke("exit", 9), /already pending/);
    assert.deepEqual(f.calls, [["unmaximize"]]);
    stop.resolve();
    await first;
    assert.deepEqual(f.calls, [["unmaximize"], ["exit", 7]]);
});

test("failed core cleanup prevents native exit and leaves an explicit retry available", async (t) => {
    let fail = true;
    const f = commands(t, {
        async stopCore() {
            if (fail) throw Error("fixture core cleanup failed");
        }
    });
    await assert.rejects(f.invoke("exit", 2), /cleanup failed/);
    assert.equal(
        f.calls.some((call) => call[0] === "exit"),
        false
    );
    fail = false;
    await f.invoke("exit", 2);
    assert.deepEqual(f.calls.at(-1), ["exit", 2]);
});

test("cleanup completion preserves a lightweight service once and quits only once", (t) => {
    const f = commands(t);
    f.cleanup("lightweight");
    f.cleanup("lightweight");
    f.invoke("quit");
    assert.equal(f.app.isQuiting, true);
    assert.deepEqual(f.calls, [["preserve"], ["quit"]]);
});
