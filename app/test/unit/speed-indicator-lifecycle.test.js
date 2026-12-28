"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const path = require("node:path");
const { ApplicationCommands } = require("../../main/src/main/features/application/register-application-ipc");
const { registerCoreShutdown } = require("../../main/src/main/features/clash-core/register-core-shutdown");
const { registerMainWindowLifecycle } = require("../../main/src/main/features/window/register-main-window-lifecycle");
const {
    SpeedIndicator,
    registerSpeedIndicator
} = require("../../main/src/main/features/tray/register-speed-indicator");

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}
function fixture({ load = async () => {}, app } = {}) {
    const windows = [],
        loads = [];
    class Window {
        constructor(options) {
            this.options = options;
            this.sent = [];
            this.bounds = [];
            this.destroyed = false;
            this.webContents = { send: (...args) => this.sent.push(args) };
            windows.push(this);
        }
        loadFile(file) {
            loads.push(file);
            return load(file);
        }
        show() {}
        setBounds(value) {
            this.bounds.push(value);
        }
        destroy() {
            this.destroyed = true;
        }
        isDestroyed() {
            return this.destroyed;
        }
    }
    const nativeImage = {
        createFromDataURL: (source) => ({
            crop: () => ({
                toDataURL: () => `data:image/png;base64,${Buffer.from(source).toString("base64")}`,
                getSize: () => ({ width: 88, height: 69 })
            })
        })
    };
    let tray = { setImage() {} };
    const dependencies = {
        BrowserWindow: Window,
        nativeImage,
        path,
        staticRoot: "packaged",
        preloadPath: "isolated-preload",
        getTray: () => tray,
        platform: "win32"
    };
    const owner = app
        ? registerSpeedIndicator({ ...dependencies, app, ipcMain: new EventEmitter() })
        : new SpeedIndicator(dependencies);
    return {
        owner,
        windows,
        loads,
        detach() {
            tray = null;
        }
    };
}

test("an explicit quit waits for the core, then retires the non-closable indicator before window closure", async () => {
    const app = new EventEmitter();
    const order = [];
    const dashboard = Object.assign(new EventEmitter(), {
        webContents: { mainFrame: {}, send() {} },
        isMaximized: () => false,
        blur() {},
        hide: () => order.push("hide")
    });
    registerMainWindowLifecycle({
        mainWindow: dashboard,
        app,
        platform: "win32",
        getTray: () => ({}),
        globalShortcut: { unregisterAll: () => order.push("shortcuts") }
    });
    const gate = deferred();
    const shutdown = registerCoreShutdown({
        app,
        lifecycle: {
            shutdown() {
                order.push("stop");
                return gate.promise;
            }
        },
        logger: { error: assert.fail }
    });
    const previous = app.listenerCount("before-quit");
    const h = fixture({ app });
    await h.owner.update("traffic", 90);
    const indicator = h.owner.getWindow();
    assert.equal(indicator.options.closable, false);
    app.quit = () => {
        const event = new Event("before-quit", { cancelable: true });
        app.emit("before-quit", event);
        if (event.defaultPrevented) return;
        const close = new Event("close", { cancelable: true });
        dashboard.emit("close", close);
        if (close.defaultPrevented) return;
        dashboard.emit("closed");
        // Electron emits will-quit only after every native window has closed.
        if (!indicator.destroyed) return;
        app.emit("will-quit", new Event("will-quit", { cancelable: true }));
    };
    app.on("will-quit", () => order.push("quit"));
    app.quit();
    assert.deepEqual(order, ["hide"]);
    assert.equal(h.owner.getWindow(), indicator);
    const commands = new ApplicationCommands({ app, getMainWindow: () => dashboard });
    commands.cleanupDone({ sender: dashboard.webContents, senderFrame: dashboard.webContents.mainFrame });
    assert.deepEqual(order, ["hide", "stop"]);
    assert.equal(indicator.destroyed, false);
    gate.resolve();
    await shutdown.stopCore();
    await new Promise(setImmediate);
    assert.deepEqual(order, ["hide", "stop", "shortcuts", "quit"]);
    assert.equal(indicator.destroyed, true);
    assert.equal(h.owner.getWindow(), null);
    assert.equal(app.listenerCount("before-quit"), previous);
    await h.owner.update("late", 90);
    assert.equal(h.windows.length, 1);
});

test("a veto keeps the indicator alive, while a confirmed quit during load blocks pending frames", async () => {
    const app = new EventEmitter();
    const gate = deferred();
    app.isQuiting = true;
    app.once("before-quit", (event) => event.preventDefault());
    const h = fixture({ app, load: () => gate.promise });
    const pending = h.owner.update("pending", 90);
    const indicator = h.owner.getWindow();
    app.emit("before-quit", new Event("before-quit", { cancelable: true }));
    assert.equal(indicator.destroyed, false);
    const last = h.owner.update("late", 90);
    app.emit("before-quit", new Event("before-quit", { cancelable: true }));
    assert.equal(indicator.destroyed, true);
    gate.resolve();
    await Promise.all([pending, last]);
    assert.deepEqual(indicator.sent, []);
    assert.equal(h.owner.getWindow(), null);
    assert.equal(h.windows.length, 1);
});

test("frames coalesce while the packaged shell loads and subsequent updates never reload it", async () => {
    const entered = deferred(),
        gate = deferred();
    const h = fixture({
        load: async () => {
            entered.resolve();
            await gate.promise;
        }
    });
    const first = h.owner.update("first", 80, "#fff");
    await entered.promise;
    const queued = Array.from({ length: 100 }, (_value, index) =>
        h.owner.update(`frame-${index}`, 81 + index, "#123456")
    );
    assert.equal(h.windows.length, 1);
    assert.equal(h.windows[0].sent.length, 0);
    assert.deepEqual(h.loads, [path.join("packaged", "indicator.html")]);
    gate.resolve();
    await Promise.all([first, ...queued]);
    assert.equal(h.windows[0].sent.length, 1);
    assert.deepEqual(h.windows[0].sent[0], [
        "speed-update-win",
        `data:image/png;base64,${Buffer.from("frame-99").toString("base64")}`,
        "#123456"
    ]);
    await h.owner.update("next", 100, "#fff");
    assert.equal(h.loads.length, 1);
    assert.equal(h.windows[0].sent.length, 2);
    await h.owner.update("", 60);
    assert.equal(h.owner.getWindow(), null);
    assert.equal(h.windows[0].destroyed, true);
});

test("hiding during a delayed shell load retires the old window and a new generation can resume", async () => {
    const entered = deferred(),
        gate = deferred();
    let loads = 0;
    const h = fixture({
        load: async () => {
            if (++loads === 1) {
                entered.resolve();
                await gate.promise;
            }
        }
    });
    const first = h.owner.update("first", 80);
    await entered.promise;
    await h.owner.update("", 60);
    const next = h.owner.update("replacement", 90);
    gate.resolve();
    await Promise.all([first, next]);
    assert.equal(h.windows.length, 2);
    assert.equal(h.windows[0].destroyed, true);
    assert.equal(h.windows[0].sent.length, 0);
    assert.equal(h.windows[1].sent.length, 1);
    assert.match(h.windows[1].sent[0][1], new RegExp(Buffer.from("replacement").toString("base64")));
    await h.owner.dispose();
});

test("a failed packaged shell load destroys the window and permits the next frame to retry", async () => {
    let fail = true;
    const h = fixture({
        load: async () => {
            if (fail) throw Error("synthetic load failure");
        }
    });
    await h.owner.update("first", 80);
    assert.equal(h.windows.length, 1);
    assert.equal(h.windows[0].destroyed, true);
    assert.equal(h.owner.getWindow(), null);
    fail = false;
    await h.owner.update("retry", 90);
    assert.equal(h.windows.length, 2);
    assert.equal(h.windows[1].sent.length, 1);
    assert.deepEqual(h.loads, [path.join("packaged", "indicator.html"), path.join("packaged", "indicator.html")]);
    await h.owner.dispose();
    assert.equal(h.owner.getWindow(), null);
    await h.owner.update("retired", 100);
    assert.equal(h.loads.length, 2);
});

test("disposal or a detached tray retires a pending native load without sending a late frame", async () => {
    for (const detach of [false, true]) {
        const entered = deferred(),
            gate = deferred();
        const h = fixture({
            load: async () => {
                entered.resolve();
                await gate.promise;
            }
        });
        const loading = h.owner.update("pending", 80);
        await entered.promise;
        let disposing;
        if (detach) h.detach();
        else disposing = h.owner.dispose();
        gate.resolve();
        await Promise.all([loading, disposing]);
        assert.equal(h.windows[0].destroyed, true);
        assert.deepEqual(h.windows[0].sent, []);
        assert.equal(h.owner.getWindow(), null);
    }
});

test("macOS indicator keeps template image sizing without creating a window or using file IO", async () => {
    const effects = [];
    const image = {
        crop(bounds) {
            effects.push(["crop", bounds]);
            return this;
        },
        resize(size) {
            effects.push(["resize", size]);
            return this;
        },
        setTemplateImage(value) {
            effects.push(["template", value]);
        }
    };
    const owner = new SpeedIndicator({
        platform: "darwin",
        nativeImage: {
            createFromDataURL: () => image,
            createFromPath: (file) => {
                effects.push(["path", file]);
                return image;
            }
        },
        getTray: () => ({ setImage: (value) => effects.push(["image", value]) }),
        path,
        staticRoot: "packaged",
        preloadPath: "unused",
        BrowserWindow: class {
            constructor() {
                throw Error("must not open a window");
            }
        }
    });
    await owner.update("frame", 80);
    assert.deepEqual(effects.slice(0, 3), [
        ["crop", { x: 0, y: 0, width: 80, height: 69 }],
        ["resize", { height: 23 }],
        ["template", true]
    ]);
    effects.length = 0;
    await owner.update("", 80);
    assert.match(effects[0][1], /logo_64_eyes.png$/);
    assert.deepEqual(effects[1], ["resize", { height: 23 }]);
    assert.equal(owner.getWindow(), null);
    await owner.dispose();
});

test("an externally destroyed indicator can be recreated on the next frame", async () => {
    const h = fixture();
    await h.owner.update("first", 80);
    h.windows[0].destroy();
    await h.owner.update("next", 90);
    assert.equal(h.windows.length, 2);
    assert.equal(h.windows[1].sent.length, 1);
    assert.deepEqual(h.loads, [path.join("packaged", "indicator.html"), path.join("packaged", "indicator.html")]);
    await h.owner.dispose();
});
