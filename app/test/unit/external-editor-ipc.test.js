"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { EventEmitter } = require("node:events");
const yaml = require("../../main/node_modules/yaml");
const {
    registerExternalEditorIpc,
    splitEditorCommand,
    resolveEditorLaunch
} = require("../../main/src/main/features/settings/register-external-editor-ipc");

test("editor arguments preserve quoted paths without interpreting shell operators", async () => {
    assert.deepEqual(splitEditorCommand('"C:\\Program Files\\Editor\\editor.exe" --wait "two words"'), [
        "C:\\Program Files\\Editor\\editor.exe",
        "--wait",
        "two words"
    ]);
    assert.deepEqual(splitEditorCommand("editor --wait && untrusted"), ["editor", "--wait", "&&", "untrusted"]);
    assert.throws(() => splitEditorCommand('editor "unclosed'), /quote/);
    const winPath = path.win32;
    const root = "C:\\tools\\VS Code";
    const files = new Set([
        winPath.join(root, "bin", "code.cmd"),
        winPath.join(root, "Code.exe"),
        winPath.join(root, "resources", "app", "out", "cli.js")
    ]);
    const launch = await resolveEditorLaunch({
        command: "code --wait",
        platform: "win32",
        path: winPath,
        fs: {
            promises: {
                async access(file) {
                    if (!files.has(file)) throw Error("fixture missing");
                }
            }
        },
        environment: { PATH: winPath.join(root, "bin") }
    });
    assert.equal(launch.executable, winPath.join(root, "Code.exe"));
    assert.deepEqual(launch.args, [winPath.join(root, "resources", "app", "out", "cli.js"), "--wait"]);
    assert.equal(launch.env.ELECTRON_RUN_AS_NODE, "1");
});

test("editor IPC selects saved commands, uses one private temporary file and cleans it after completion", async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-editor-ipc-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const home = path.join(root, ".config", "clash");
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(
        path.join(home, "cfw-settings.yaml"),
        yaml.stringify({ editor: 2, editorCustomCommand: 'saved-editor --wait "saved argument"' })
    );
    const mainFrame = {};
    const webContents = Object.assign(new EventEmitter(), { mainFrame });
    let handler;
    let target;
    let calls = 0;
    registerExternalEditorIpc({
        ipcMain: {
            handle(_channel, callback) {
                handler = callback;
            }
        },
        app: { getPath: (name) => (name === "home" || name === "temp" ? root : path.join(root, "app.exe")), once() {} },
        getMainWindow: () => ({ webContents }),
        fs,
        path,
        yaml,
        environment: {},
        childProcess: {
            spawn(executable, args, options) {
                calls++;
                assert.equal(executable, "saved-editor");
                assert.deepEqual(args.slice(0, -1), ["--wait", "saved argument"]);
                assert.equal(options.shell, false);
                target = args.at(-1);
                assert.equal(fs.readFileSync(target, "utf8"), "initial content");
                const child = Object.assign(new EventEmitter(), { kill() {} });
                queueMicrotask(() => {
                    fs.writeFileSync(target, "edited content");
                    child.emit("exit", 0);
                });
                return child;
            }
        }
    });
    const event = { sender: webContents, senderFrame: mainFrame };
    const request = {
        home,
        language: "yaml",
        content: "initial content",
        command: "renderer injection",
        target: "/arbitrary"
    };
    assert.throws(() => handler({ ...event, senderFrame: {} }, "edit", request), /sender/);
    assert.throws(() => handler(event, "edit", { ...request, language: "../executable" }), /content/);
    assert.equal(await handler(event, "edit", request), "edited content");
    assert.equal(calls, 1);
    assert.equal(fs.existsSync(target), false);
    assert.equal(
        fs.readdirSync(root).some((name) => name.startsWith("cfw-external-editor-")),
        false
    );
});

test("external editor completes a real portable child process using only a temporary document", async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-editor-cli-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const home = path.join(root, ".config", "clash");
    fs.mkdirSync(home, { recursive: true });
    const quote = (value) => {
        assert.ok(!value.includes('"'), "fixture paths must not contain quotes");
        return `"${value}"`;
    };
    const command = `${quote(process.execPath)} ${quote(path.resolve(__dirname, "../fixtures/external-editor-cli.js"))}`;
    fs.writeFileSync(path.join(home, "cfw-settings.yaml"), yaml.stringify({ editor: 2, editorCustomCommand: command }));
    const mainFrame = {};
    const webContents = Object.assign(new EventEmitter(), { mainFrame });
    let handler;
    registerExternalEditorIpc({
        ipcMain: {
            handle(_channel, callback) {
                handler = callback;
            }
        },
        app: { getPath: (name) => (name === "home" || name === "temp" ? root : path.join(root, "app.exe")), once() {} },
        getMainWindow: () => ({ webContents }),
        fs,
        path,
        yaml,
        childProcess: require("node:child_process")
    });
    assert.equal(
        await handler({ sender: webContents, senderFrame: mainFrame }, "edit", {
            home,
            language: "yaml",
            content: "original"
        }),
        "original :: edited by CLI"
    );
    assert.equal(
        fs.readdirSync(root).some((name) => name.startsWith("cfw-external-editor-")),
        false
    );
});

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}
function asynchronousEditor(
    t,
    {
        beforeDirectory = async () => {},
        realpath = async (file) => fs.promises.realpath(file),
        unlink = (file) => fs.promises.unlink(file),
        rmdir = (directory) => fs.promises.rmdir(directory),
        onDraftOpen = () => {}
    } = {}
) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-editor-owned-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const home = path.join(root, ".config", "clash");
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(
        path.join(home, "cfw-settings.yaml"),
        yaml.stringify({ editor: 2, editorCustomCommand: "saved-editor --wait" })
    );
    const events = new EventEmitter(),
        sender = Object.assign(new EventEmitter(), { mainFrame: {} }),
        children = [],
        removed = [];
    const synchronous = Object.fromEntries(
        Object.entries(fs)
            .filter(([key, value]) => key.endsWith("Sync") && typeof value === "function")
            .map(([key]) => [
                key,
                () => {
                    throw Error("synchronous editor IO must not run");
                }
            ])
    );
    const io = {
        ...fs,
        ...synchronous,
        promises: {
            ...fs.promises,
            realpath,
            async mkdtemp(prefix) {
                await beforeDirectory();
                return fs.promises.mkdtemp(prefix);
            },
            async open(file, ...args) {
                if (path.basename(file).startsWith("close-to-save.")) onDraftOpen(file, args);
                return fs.promises.open(file, ...args);
            },
            unlink,
            async rmdir(directory) {
                await rmdir(directory);
                removed.push(directory);
                events.emit("cleaned");
            }
        }
    };
    let handler;
    const appListeners = new Map();
    const service = registerExternalEditorIpc({
        fs: io,
        path,
        yaml,
        platform: process.platform,
        environment: {},
        ipcMain: {
            handle(_name, callback) {
                handler = callback;
            }
        },
        getMainWindow: () => ({ webContents: sender }),
        app: {
            getPath: (name) => (name === "home" || name === "temp" ? root : path.join(root, "app.exe")),
            once: (event, callback) => appListeners.set(event, callback)
        },
        childProcess: {
            spawn(executable, args, options) {
                assert.equal(executable, "saved-editor");
                assert.equal(options.shell, false);
                assert.equal(options.windowsHide, true);
                const child = Object.assign(new EventEmitter(), {
                    target: args.at(-1),
                    kills: 0,
                    kill() {
                        this.kills++;
                        this.emit("exit", null);
                    }
                });
                children.push(child);
                events.emit("spawned", child);
                return child;
            }
        }
    });
    const event = { sender, senderFrame: sender.mainFrame };
    return {
        root,
        home,
        event,
        events,
        children,
        removed,
        service,
        sender,
        appListeners,
        edit: (content) => handler(event, "edit", { home, language: "yaml", content, command: "ignored-injection" }),
        cancel: () => handler(event, "cancel"),
        async complete(child, content) {
            await fs.promises.writeFile(child.target, content);
            child.emit("exit", 0);
        }
    };
}

test("editor session uses only async filesystem paths and returns output after private-document cleanup", async (t) => {
    const host = asynchronousEditor(t);
    const spawned = new Promise((resolve) => host.events.once("spawned", resolve));
    const editing = host.edit("original");
    const child = await spawned;
    assert.equal(await fs.promises.readFile(child.target, "utf8"), "original");
    await host.complete(child, "saved through async editor");
    assert.equal(await editing, "saved through async editor");
    assert.equal(fs.existsSync(child.target), false);
    assert.equal(host.removed.length, 1);
});

test("cancel settles during pending preparation and cannot launch a late editor or strand its private file", async (t) => {
    const entered = deferred(),
        gate = deferred();
    let draftOpens = 0;
    const host = asynchronousEditor(t, {
        onDraftOpen: () => draftOpens++,
        beforeDirectory: async () => {
            entered.resolve();
            await gate.promise;
        }
    });
    const editing = host.edit("cancel before temporary directory returns");
    const rejected = assert.rejects(editing, /failed or was cancelled/);
    await entered.promise;
    host.cancel();
    await rejected;
    assert.equal(host.children.length, 0);
    const cleaned = new Promise((resolve) => host.events.once("cleaned", resolve));
    gate.resolve();
    await cleaned;
    assert.equal(host.children.length, 0);
    assert.equal(draftOpens, 0);
    assert.equal(host.removed.length, 1);
    assert.equal(
        fs.readdirSync(host.root).some((name) => name.startsWith("cfw-external-editor-")),
        false
    );
});

test("editor cleanup retries transient locks and preserves unrelated directory contents", async (t) => {
    let unlinkAttempts = 0;
    const host = asynchronousEditor(t, {
        unlink: async (file) => {
            if (++unlinkAttempts < 3) throw Object.assign(Error("locked"), { code: "EBUSY" });
            await fs.promises.unlink(file);
        }
    });
    const spawned = new Promise((resolve) => host.events.once("spawned", resolve));
    const editing = host.edit("draft");
    const child = await spawned;
    const sibling = path.join(path.dirname(child.target), "other-file.txt");
    await fs.promises.writeFile(sibling, "keep");
    await host.complete(child, "edited");
    assert.equal(await editing, "edited");
    assert.equal(unlinkAttempts, 3);
    assert.equal(fs.existsSync(child.target), false);
    assert.equal(await fs.promises.readFile(sibling, "utf8"), "keep");
});

test("editor cleanup retries a temporarily locked empty directory", async (t) => {
    let attempts = 0;
    const host = asynchronousEditor(t, {
        rmdir: async (directory) => {
            if (++attempts === 1) throw Object.assign(Error("locked"), { code: "EPERM" });
            await fs.promises.rmdir(directory);
        }
    });
    const spawned = new Promise((resolve) => host.events.once("spawned", resolve));
    const editing = host.edit("draft");
    const child = await spawned;
    child.emit("exit", 0);
    assert.equal(await editing, "draft");
    assert.equal(attempts, 2);
    assert.equal(fs.existsSync(path.dirname(child.target)), false);
});

test("a replaced editor directory is never read or removed", async (t) => {
    const host = asynchronousEditor(t);
    const spawned = new Promise((resolve) => host.events.once("spawned", resolve));
    const editing = host.edit("draft");
    const rejected = assert.rejects(editing, /failed or was cancelled/);
    const child = await spawned;
    const directory = path.dirname(child.target);
    const moved = path.join(host.root, "original-directory");
    await fs.promises.rename(directory, moved);
    await fs.promises.mkdir(directory);
    await fs.promises.writeFile(child.target, "unrelated");
    child.emit("exit", 0);
    await rejected;
    assert.equal(await fs.promises.readFile(child.target, "utf8"), "unrelated");
    assert.equal(await fs.promises.readFile(path.join(moved, path.basename(child.target)), "utf8"), "draft");
});

test("an editor may atomically replace its draft and the verified replacement is cleaned", async (t) => {
    const host = asynchronousEditor(t);
    const spawned = new Promise((resolve) => host.events.once("spawned", resolve));
    const editing = host.edit("draft");
    const child = await spawned;
    const replacement = path.join(path.dirname(child.target), "saved.tmp");
    await fs.promises.writeFile(replacement, "saved by rename");
    await fs.promises.rename(replacement, child.target);
    child.emit("exit", 0);
    assert.equal(await editing, "saved by rename");
    assert.equal(fs.existsSync(path.dirname(child.target)), false);
});

test("a failed editor cannot cause an unverified replacement to be deleted", async (t) => {
    const host = asynchronousEditor(t);
    const spawned = new Promise((resolve) => host.events.once("spawned", resolve));
    const editing = host.edit("draft");
    const rejected = assert.rejects(editing, /failed or was cancelled/);
    const child = await spawned;
    const replacement = path.join(path.dirname(child.target), "saved.tmp");
    await fs.promises.writeFile(replacement, "unverified");
    await fs.promises.rename(replacement, child.target);
    child.emit("exit", 1);
    await rejected;
    assert.equal(await fs.promises.readFile(child.target, "utf8"), "unverified");
});

test("a superseded editor cannot erase the newer job and reload cancels only the current child", async (t) => {
    const host = asynchronousEditor(t);
    const firstSpawn = new Promise((resolve) => host.events.once("spawned", resolve));
    const first = host.edit("first");
    const firstRejected = assert.rejects(first, /failed or was cancelled/);
    const old = await firstSpawn;
    const nextSpawn = new Promise((resolve) => host.events.once("spawned", resolve));
    const second = host.edit("second");
    const secondRejected = assert.rejects(second, /failed or was cancelled/);
    const current = await nextSpawn;
    await firstRejected;
    assert.equal(old.kills, 1);
    assert.equal(current.kills, 0);
    old.emit("exit", 0);
    host.sender.emit("did-start-navigation", {}, "file:///fixture", false, true);
    await secondRejected;
    assert.equal(current.kills, 1);
    const quittingSpawn = new Promise((resolve) => host.events.once("spawned", resolve));
    const quitting = host.edit("third");
    const quittingRejected = assert.rejects(quitting, /failed or was cancelled/);
    const last = await quittingSpawn;
    host.appListeners.get("will-quit")();
    await quittingRejected;
    assert.equal(last.kills, 1);
    assert.throws(() => host.edit("after quit"), /unavailable/);
});

test("redirected editor output is rejected before a bounded read and cleanup still removes its private document", async (t) => {
    const host = asynchronousEditor(t, {
        realpath: async (file) =>
            path.basename(file) === "close-to-save.yml"
                ? path.join(os.tmpdir(), "unowned-editor-output.yml")
                : fs.promises.realpath(file)
    });
    const spawned = new Promise((resolve) => host.events.once("spawned", resolve));
    const editing = host.edit("private draft");
    const rejected = assert.rejects(editing, /failed or was cancelled/);
    const child = await spawned;
    await host.complete(child, "ignored redirected content");
    await rejected;
    assert.equal(fs.existsSync(child.target), false);
    assert.equal(host.removed.length, 1);
});

test("redirected settings cannot choose an editor command or create a private document", async (t) => {
    const redirected = asynchronousEditor(t, {
        realpath: async (file) =>
            path.basename(file) === "cfw-settings.yaml"
                ? path.join(os.tmpdir(), "unowned", "cfw-settings.yaml")
                : fs.promises.realpath(file)
    });
    await assert.rejects(redirected.edit("untouched draft"), /failed or was cancelled/);
    assert.equal(redirected.children.length, 0);
    assert.deepEqual(redirected.removed, []);
});
