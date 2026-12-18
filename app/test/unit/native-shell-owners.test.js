"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { DashboardDialogs } = require("../../main/src/main/features/dialog/register-dialog-ipc");
const { DashboardNavigation } = require("../../main/src/main/features/navigation/register-navigation-ipc");
const {
    DashboardClipboard,
    MAX_CLIPBOARD_TEXT_LENGTH
} = require("../../main/src/main/features/application/register-clipboard-ipc");
const { registerNativeThemeIpc } = require("../../main/src/main/features/theme/register-native-theme-ipc");

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}
function dashboard() {
    const window = {
        webContents: Object.assign(new EventEmitter(), { mainFrame: {}, send() {} }),
        isDestroyed: () => false
    };
    return {
        window,
        getMainWindow: () => window,
        event: () => ({ sender: window.webContents, senderFrame: window.webContents.mainFrame })
    };
}

test("native file selection uses the async API and suppresses a selection completed after reload", async () => {
    const f = dashboard(),
        selected = deferred();
    let calls = 0;
    const owner = new DashboardDialogs({
        ...f,
        dialog: {
            showOpenDialogSync() {
                assert.fail("File selection must not block the main thread");
            },
            async showOpenDialog(window, options) {
                assert.equal(window, f.window);
                assert.equal(options.title, "Fixture");
                calls++;
                return selected.promise;
            }
        }
    });
    assert.throws(() => owner.execute({ ...f.event(), senderFrame: {} }, "showOpenDialogSync", {}), /sender/);
    const pending = owner.execute(f.event(), "showOpenDialogSync", { title: "Fixture" });
    assert.equal(calls, 1);
    f.window.webContents.emit("did-start-navigation", {}, "file:///fixture", false, true);
    selected.resolve({ canceled: false, filePaths: ["fixture-selected-file"] });
    assert.equal(await pending, undefined);
    assert.deepEqual(await owner.execute(f.event(), "showOpenDialogSync", { title: "Fixture" }), [
        "fixture-selected-file"
    ]);
});

test("a retired native message decision cannot confirm an action in a reloaded dashboard", async () => {
    const f = dashboard(),
        response = deferred();
    const owner = new DashboardDialogs({ ...f, dialog: { showMessageBox: async () => response.promise } });
    const pending = owner.execute(f.event(), "showMessageBox", { message: "Fixture", buttons: ["Confirm"] });
    f.window.webContents.emit("did-start-navigation", {}, "file:///fixture", false, true);
    response.resolve({ response: 0 });
    assert.deepEqual(await pending, { response: -1, checkboxChecked: false });
});

test("native theme subscriptions tolerate absent or retiring windows and release on quit", () => {
    const app = new EventEmitter(),
        nativeTheme = Object.assign(new EventEmitter(), { shouldUseDarkColors: true });
    let window;
    const messages = [];
    const owner = registerNativeThemeIpc({ app, nativeTheme, getMainWindow: () => window, ipcMain: { handle() {} } });
    nativeTheme.emit("updated");
    window = { webContents: { send: (...args) => messages.push(args) } };
    nativeTheme.emit("updated");
    assert.deepEqual(messages, [["native-theme-updated", true]]);
    window.webContents.send = () => {
        throw Error("fixture dashboard retired");
    };
    assert.doesNotThrow(() => nativeTheme.emit("updated"));
    app.emit("will-quit");
    assert.equal(nativeTheme.listenerCount("updated"), 0);
    owner.updated();
});

test("clipboard authorization excludes subframes and only confirms successful bounded writes", async () => {
    const f = dashboard(),
        writes = [];
    let fail = false;
    const owner = new DashboardClipboard({
        ...f,
        clipboard: {
            readText: () => "fixture selection",
            async writeText(value) {
                if (fail) throw Error("fixture clipboard unavailable");
                writes.push(value);
            }
        }
    });
    await assert.rejects(owner.execute({ ...f.event(), senderFrame: {} }, "readText"), /main window/);
    await assert.rejects(
        owner.execute(f.event(), "writeText", "x".repeat(MAX_CLIPBOARD_TEXT_LENGTH + 1)),
        /Unsupported/
    );
    assert.deepEqual(writes, []);
    assert.equal(await owner.execute(f.event(), "readText"), "fixture selection");
    assert.equal(await owner.execute(f.event(), "writeText", "fixture selection"), true);
    fail = true;
    await assert.rejects(owner.execute(f.event(), "writeText", "failed"), /unavailable/);
    assert.deepEqual(writes, ["fixture selection"]);
});

for (const replacement of ["frame", "document"])
    test(`application folder reads reauthorize the asynchronous ${replacement} before opening the native shell`, async (t) => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-shell-folder-"));
        t.after(() => fs.rmSync(root, { recursive: true, force: true }));
        const home = path.join(root, ".config", "clash");
        await fs.promises.mkdir(home, { recursive: true });
        const f = dashboard(),
            blocked = deferred(),
            opened = [];
        const asyncFs = new Proxy(fs, {
            get(target, key) {
                if (typeof key === "string" && key.endsWith("Sync"))
                    return () => {
                        throw Error("Unexpected synchronous IO");
                    };
                return key === "promises"
                    ? {
                          ...fs.promises,
                          async stat(file) {
                              await blocked.promise;
                              return fs.promises.stat(file);
                          }
                      }
                    : Reflect.get(target, key);
            }
        });
        const owner = new DashboardNavigation({
            ...f,
            fs: asyncFs,
            path,
            app: { getPath: (name) => (name === "exe" ? path.join(root, "app.exe") : root) },
            shell: { openPath: (file) => opened.push(file), showItemInFolder() {}, openExternal() {} }
        });
        assert.throws(() => owner.folder(f.event(), "home", root), /Unsupported/);
        const pending = owner.folder(f.event(), "home", home);
        if (replacement === "frame") f.window.webContents.mainFrame = {};
        else f.window.webContents.emit("did-start-navigation", {}, "file:///fixture", false, true);
        blocked.resolve();
        await assert.rejects(pending, /sender|document/);
        assert.deepEqual(opened, []);
        await owner.folder(f.event(), "home", home);
        assert.deepEqual(opened, [await fs.promises.realpath(home)]);
    });

test("external navigation retains HTTPS/loopback scope and explicit HTTP opt-in", () => {
    const f = dashboard(),
        opened = [];
    let allowHttp = false;
    const owner = new DashboardNavigation({
        ...f,
        path,
        app: { getPath: () => "/fixture" },
        allowExternalHttp: () => allowHttp,
        shell: { openExternal: (url) => opened.push(url) }
    });
    assert.throws(() => owner.external(f.event(), "javascript:fixture"), /Unsupported/);
    assert.throws(() => owner.external(f.event(), "http://example.invalid/"), /Unsupported/);
    owner.external(f.event(), "https://example.invalid/");
    owner.external(f.event(), "http://127.0.0.1:9090/");
    allowHttp = true;
    owner.external(f.event(), "http://example.invalid/");
    assert.deepEqual(opened, ["https://example.invalid/", "http://127.0.0.1:9090/", "http://example.invalid/"]);
});
