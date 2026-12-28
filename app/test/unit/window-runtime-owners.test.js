"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const path = require("node:path");
const { WindowPresentation } = require("../../main/src/main/features/window/show-main-window");
const { MainWindowShell } = require("../../main/src/main/features/window/create-main-window");
const { registerMainWindowLifecycle } = require("../../main/src/main/features/window/register-main-window-lifecycle");
const { WindowOperations } = require("../../main/src/main/features/window/register-window-ipc");
const { EditShortcuts } = require("../../main/src/main/features/window/install-edit-shortcuts");

function deferred() {
    let resolve, reject;
    const promise = new Promise((yes, no) => {
        resolve = yes;
        reject = no;
    });
    return { promise, resolve, reject };
}
function presentedWindow() {
    return {
        calls: [],
        destroyed: false,
        isDestroyed() {
            return this.destroyed;
        },
        isMinimized: () => false,
        restore() {
            this.calls.push("restore");
        },
        show() {
            this.calls.push("show");
        },
        setVisibleOnAllWorkspaces(value) {
            this.calls.push(value);
        }
    };
}
function presentation() {
    let current = presentedWindow(),
        sequence = 0;
    const callbacks = [],
        timers = new Map();
    const owner = new WindowPresentation({
        getMainWindow: () => current,
        platform: "linux",
        setTimeoutFn(callback) {
            const id = ++sequence;
            callbacks.push(callback);
            timers.set(id, callback);
            return id;
        },
        clearTimeoutFn(id) {
            timers.delete(id);
        }
    });
    return {
        owner,
        callbacks,
        timers,
        get current() {
            return current;
        },
        replace() {
            current = presentedWindow();
            return current;
        }
    };
}

test("workspace reveals coalesce and dispose restores visibility before revoking late callbacks", () => {
    const f = presentation();
    f.owner.show();
    f.owner.show();
    assert.equal(f.callbacks.length, 1);
    assert.deepEqual(f.current.calls, [true]);
    f.owner.dispose();
    assert.equal(f.timers.size, 0);
    f.callbacks[0]();
    f.owner.show();
    assert.deepEqual(f.current.calls, [true, false]);
});

test("a delayed reveal cannot show a replaced or destroyed native window", () => {
    const f = presentation(),
        old = f.current;
    f.owner.show();
    const replacement = f.replace();
    f.owner.show();
    assert.deepEqual(old.calls, [true, false]);
    f.callbacks[0]();
    assert.deepEqual(old.calls, [true, false]);
    f.callbacks[1]();
    assert.deepEqual(replacement.calls, [true, "show", false]);
    f.owner.show();
    replacement.destroyed = true;
    f.callbacks[2]();
    assert.deepEqual(replacement.calls, [true, "show", false, true]);
    f.owner.dispose();
});

function shellFixture(dialog) {
    let created,
        relaunches = 0,
        quits = 0,
        dialogs = 0;
    class Window extends EventEmitter {
        constructor(options) {
            super();
            created = this;
            this.options = options;
            this.destroyed = false;
            this.webContents = Object.assign(new EventEmitter(), { paste() {} });
        }
        setMenu() {}
        loadURL() {}
        isDestroyed() {
            return this.destroyed;
        }
    }
    const shell = new MainWindowShell({
        BrowserWindow: Window,
        nativeTheme: { shouldUseDarkColors: false },
        path,
        preloadPath: "fixture-preload.js",
        staticRoot: "fixture",
        isLinux: () => false,
        app: {
            getVersion: () => "fixture",
            quit() {
                quits++;
            }
        },
        dialog: {
            showMessageBox(...args) {
                dialogs++;
                return dialog(...args);
            }
        },
        platform: "win32",
        url: "file:///fixture.html",
        onRelaunch() {
            relaunches++;
        }
    });
    shell.create();
    return {
        shell,
        get window() {
            return created;
        },
        get relaunches() {
            return relaunches;
        },
        get quits() {
            return quits;
        },
        get dialogs() {
            return dialogs;
        }
    };
}

test("renderer crashes share one native decision and closing the shell fences its result", async () => {
    const response = deferred(),
        f = shellFixture(() => response.promise);
    const first = f.shell.rendererGone({ reason: "crashed" });
    assert.equal(f.shell.rendererGone({ reason: "crashed" }), first);
    await Promise.resolve();
    assert.equal(f.dialogs, 1);
    f.window.destroyed = true;
    f.window.emit("closed");
    response.resolve({ response: 0 });
    await first;
    assert.equal(f.relaunches, 0);
    assert.equal(f.quits, 0);
    assert.equal(f.window.webContents.listenerCount("before-input-event"), 0);
    assert.throws(() => f.shell.create(), /closed/);
});

test("a rejected native crash dialog releases its reservation for a subsequent decision", async () => {
    let reject = true;
    const f = shellFixture(async () => {
        if (reject) throw Error("window closing");
        return { response: 1 };
    });
    await f.shell.rendererGone({ reason: "crashed" });
    assert.equal(f.quits, 0);
    assert.equal(f.relaunches, 0);
    reject = false;
    await f.shell.rendererGone({ reason: "crashed" });
    assert.equal(f.dialogs, 2);
    assert.equal(f.quits, 1);
    await f.shell.rendererGone({ reason: "killed" });
    assert.equal(f.dialogs, 2);
    f.shell.dispose();
});

test("closing a shell before its reserved crash task runs prevents native UI", async () => {
    const f = shellFixture(async () => ({ response: 0 }));
    const pending = f.shell.rendererGone({ reason: "crashed" });
    f.shell.dispose();
    await pending;
    assert.equal(f.dialogs, 0);
    assert.equal(f.relaunches, 0);
});

test("window lifecycle unbinds all owned notifications after the native window closes", () => {
    const window = new EventEmitter(),
        messages = [],
        effects = [];
    Object.assign(window, {
        webContents: { send: (...args) => messages.push(args) },
        isMaximized: () => true,
        unmaximize: () => effects.push("unmaximize"),
        isFullScreen: () => false,
        setFullScreen() {},
        blur() {
            effects.push("blur");
        },
        hide() {
            effects.push("hide");
        },
        minimize() {
            effects.push("minimize");
        }
    });
    const app = {
        isQuiting: false,
        dock: {
            show() {
                effects.push("dock-show");
            },
            hide() {
                effects.push("dock-hide");
            }
        }
    };
    let requiresDesktop = false;
    const owner = registerMainWindowLifecycle({
        mainWindow: window,
        app,
        requiresDesktop: () => requiresDesktop,
        getTray: () => true,
        platform: "darwin",
        globalShortcut: {
            unregisterAll() {
                effects.push("unregister");
            }
        }
    });
    owner.install();
    assert.equal(window.listenerCount("close"), 1);
    let prevented = 0;
    window.emit("show");
    window.emit("close", {
        preventDefault() {
            prevented++;
        }
    });
    assert.deepEqual(effects, ["dock-show", "blur", "hide", "dock-hide"]);
    assert.equal(prevented, 1);
    assert.equal(messages.at(-1)[1], "close");
    const sent = messages.length;
    requiresDesktop = true;
    window.emit("close", { preventDefault: () => prevented++ });
    assert.equal(messages.length, sent, "do not ask Home to exit while its network resources are in use");
    assert.deepEqual(effects.slice(-3), ["blur", "hide", "dock-hide"]);
    assert.equal(prevented, 2);
    app.isQuiting = true;
    window.emit("close", {
        preventDefault() {
            prevented++;
        }
    });
    assert.deepEqual(effects.slice(-2), ["unmaximize", "unregister"]);
    assert.equal(prevented, 2);
    window.emit("closed");
    assert.equal(window.eventNames().length, 0);
    const count = messages.length;
    window.emit("hide");
    assert.equal(messages.length, count);
});

test("edit bindings own their removal and ignore paste after disposal", () => {
    let pasted = 0,
        prevented = 0;
    const contents = Object.assign(new EventEmitter(), {
        paste() {
            pasted++;
        }
    });
    const owner = new EditShortcuts(contents, "darwin"),
        input = { type: "keyDown", key: "V", meta: true };
    const event = {
        preventDefault() {
            prevented++;
        }
    };
    contents.emit("before-input-event", event, input);
    assert.equal(pasted, 1);
    assert.equal(prevented, 1);
    owner.dispose();
    owner.input(event, input);
    assert.equal(contents.listenerCount("before-input-event"), 0);
    assert.equal(pasted, 1);
});

test("window operations reject stale native handles and invalid fullscreen arguments", () => {
    let destroyed = false,
        fullscreen = false;
    const owner = new WindowOperations({
        platform: "win32",
        getMainWindow: () => ({
            isDestroyed: () => destroyed,
            setFullScreen(value) {
                fullscreen = value;
            }
        })
    });
    assert.throws(() => owner.execute("setFullScreen", ["true"]), /Invalid fullscreen/);
    owner.execute("setFullScreen", [true]);
    assert.equal(fullscreen, true);
    destroyed = true;
    assert.throws(() => owner.execute("reload", []), /unavailable/);
});
