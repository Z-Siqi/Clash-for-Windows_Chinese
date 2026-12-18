"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const yaml = require("../../main/node_modules/yaml");
const { registerUserScriptIpc } = require("../../main/src/main/features/scripts/register-user-script-ipc");

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}
function fixture(t, options = {}) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-script-jobs-"));
    const home = path.join(root, ".config", "clash");
    fs.mkdirSync(home, { recursive: true });
    fs.writeFileSync(
        path.join(home, "cfw-settings.yaml"),
        yaml.stringify({
            scriptsText: "scripts: { proxy: { code: persisted } }",
            showNotifications: true,
            ...options.settings
        })
    );
    const app = Object.assign(new EventEmitter(), {
        getPath: (name) => (name === "exe" ? path.join(root, "app.exe") : root)
    });
    let window = {
        webContents: Object.assign(new EventEmitter(), { mainFrame: {} }),
        show() {
            shows++;
        }
    };
    let shows = 0,
        now = 0,
        sequence = 0;
    const timers = new Map(),
        workers = [],
        dialogs = [],
        notifications = [],
        handlers = {};
    const runs = [],
        waiting = [];
    let activeDescriptors = 0;
    const promises = {
        ...fs.promises,
        async realpath(file) {
            if (options.hold) await options.hold.promise;
            return fs.promises.realpath(file);
        },
        async open(...args) {
            const handle = await fs.promises.open(...args);
            activeDescriptors++;
            const close = handle.close.bind(handle);
            handle.close = async () => {
                await close();
                activeDescriptors--;
            };
            return handle;
        }
    };
    const asyncFs = new Proxy(fs, {
        get(target, key) {
            if (typeof key === "string" && key.endsWith("Sync"))
                return () => {
                    throw Error(`Unexpected sync IO: ${key}`);
                };
            return key === "promises" ? promises : Reflect.get(target, key);
        }
    });
    const service = registerUserScriptIpc({
        ipcMain: {
            handle(channel, callback) {
                handlers[channel] = callback;
            }
        },
        app,
        getMainWindow: () => window,
        fs: asyncFs,
        path,
        yaml,
        platform: "linux",
        workerPath: "/fixed/script-worker.js",
        forkWorker(file, args, config) {
            assert.equal(file, "/fixed/script-worker.js");
            assert.deepEqual(args, []);
            assert.equal(config.stdio, "ignore");
            const worker = Object.assign(new EventEmitter(), {
                messages: [],
                kills: 0,
                postMessage(message) {
                    if (options.postThrows) throw Error("isolated transport failed");
                    this.messages.push(message);
                    if (message.type === "run") {
                        const run = { worker, message };
                        if (waiting.length) waiting.shift()(run);
                        else runs.push(run);
                    }
                },
                kill() {
                    this.kills++;
                }
            });
            workers.push(worker);
            return worker;
        },
        dialog: {
            async showMessageBox(_window, value) {
                dialogs.push(value);
                return options.dialogResult ? options.dialogResult.promise : { response: 0 };
            }
        },
        Notification: class extends EventEmitter {
            constructor(value) {
                super();
                this.value = value;
                this.closed = false;
                notifications.push(this);
            }
            show() {}
            close() {
                this.closed = true;
                this.emit("close");
            }
        },
        clashApi: {
            async queryDns(name, type) {
                return { data: { name, type } };
            }
        },
        clock: {
            now: () => now,
            setTimeout(callback) {
                const id = ++sequence;
                timers.set(id, callback);
                return id;
            },
            clearTimeout(id) {
                timers.delete(id);
            }
        }
    });
    t.after(async () => {
        service.close();
        await service.drainPreparations();
        assert.equal(activeDescriptors, 0, "Every owned descriptor must close before fixture deletion");
        fs.rmSync(root, { recursive: true, force: true });
    });
    return {
        home,
        app,
        workers,
        dialogs,
        notifications,
        timers,
        get activeDescriptors() {
            return activeDescriptors;
        },
        service,
        get shows() {
            return shows;
        },
        get window() {
            return window;
        },
        replaceWindow() {
            window = {
                webContents: Object.assign(new EventEmitter(), { mainFrame: {} }),
                show() {
                    shows++;
                }
            };
        },
        advance(value, fire = false) {
            now += value;
            if (fire) for (const callback of [...timers.values()]) callback();
        },
        nextRun() {
            return runs.length ? Promise.resolve(runs.shift()) : new Promise((resolve) => waiting.push(resolve));
        },
        execute(request = {}) {
            return handlers["user-script"](
                { sender: window.webContents, senderFrame: window.webContents.mainFrame },
                { home, scriptType: "proxy", ...request }
            );
        }
    };
}

test("completed script jobs revoke late native effects and clear their timers", async (t) => {
    const f = fixture(t);
    const result = f.execute({ code: "renderer source is ignored" });
    const { worker, message } = await f.nextRun();
    assert.equal(message.scriptsText, "scripts: { proxy: { code: persisted } }");
    assert.equal(Object.hasOwn(message, "code"), false);
    worker.emit("message", { type: "result", job: message.job, ok: true, value: "done" });
    assert.equal(await result, "done");
    assert.equal(f.timers.size, 0);
    for (const method of ["dialog", "notify", "resolveHost"])
        worker.emit("message", { type: "effect", job: message.job, id: 1, method, args: ["late"] });
    await new Promise(setImmediate);
    assert.equal(f.dialogs.length, 0);
    assert.equal(f.notifications.length, 0);
    assert.equal(worker.messages.length, 1);
});

test("pending asynchronous source reads reserve the limit and quit prevents late worker creation", async (t) => {
    const hold = deferred(),
        f = fixture(t, { hold });
    const results = Array.from({ length: 16 }, () => assert.rejects(f.execute(), /worker stopped/));
    assert.throws(() => f.execute(), /Too many pending/);
    f.app.emit("will-quit");
    await Promise.all(results);
    assert.equal(f.timers.size, 0);
    let quiescent = false;
    f.service.close();
    const drained = f.service.drainPreparations().then(() => {
        quiescent = true;
    });
    await Promise.resolve();
    assert.equal(quiescent, false, "Cancellation cannot claim the held filesystem continuations have finished");
    hold.resolve();
    await drained;
    assert.equal(f.activeDescriptors, 0);
    assert.equal(f.workers.length, 0);
    assert.throws(() => f.execute(), /closed/);
});

test("measured preparation deadline prevents dispatch even before its timer callback runs", async (t) => {
    const hold = deferred(),
        f = fixture(t, { hold });
    const result = assert.rejects(f.execute(), /timed out/);
    f.advance(30000);
    hold.resolve();
    await result;
    assert.equal(f.workers.length, 0);
    assert.equal(f.timers.size, 0);
});

test("worker timeout retires its jobs and old messages cannot affect a replacement worker", async (t) => {
    const f = fixture(t);
    const first = assert.rejects(f.execute(), /worker stopped/);
    const old = await f.nextRun();
    const second = assert.rejects(f.execute(), /worker stopped/);
    await f.nextRun();
    f.advance(30000, true);
    await Promise.all([first, second]);
    assert.equal(old.worker.kills, 1);
    assert.equal(f.timers.size, 0);
    const next = f.execute(),
        active = await f.nextRun();
    assert.notEqual(active.worker, old.worker);
    old.worker.emit("exit");
    old.worker.emit("message", { type: "result", job: active.message.job, ok: true, value: "foreign" });
    old.worker.emit("message", { type: "effect", job: active.message.job, id: 4, method: "dialog", args: [{}] });
    active.worker.emit("message", { type: "result", job: active.message.job, ok: true, value: "current" });
    assert.equal(await next, "current");
    assert.equal(f.dialogs.length, 0);
    assert.equal(active.worker.kills, 0);
});

test("reload fences outstanding effect replies and closes only owned notifications", async (t) => {
    const dialogResult = deferred(),
        f = fixture(t, { dialogResult });
    const result = assert.rejects(f.execute(), /worker stopped/);
    const { worker, message } = await f.nextRun();
    worker.emit("message", {
        type: "effect",
        job: message.job,
        id: 1,
        method: "dialog",
        args: [{ message: "saved script dialog" }]
    });
    worker.emit("message", { type: "effect", job: message.job, id: 2, method: "notify", args: ["saved", "body"] });
    await new Promise(setImmediate);
    assert.equal(f.dialogs.length, 1);
    assert.equal(f.notifications.length, 1);
    f.window.webContents.emit("did-start-navigation", {}, "file:///fixture", false, true);
    await result;
    const count = worker.messages.length;
    dialogResult.resolve({ response: 0 });
    f.notifications[0].emit("click");
    await new Promise(setImmediate);
    assert.equal(worker.messages.length, count);
    assert.equal(f.notifications[0].closed, true);
    assert.equal(f.shows, 0);
});

test("notification clicks remain functional after completion but not after dashboard replacement", async (t) => {
    const f = fixture(t);
    const result = f.execute(),
        { worker, message } = await f.nextRun();
    worker.emit("message", { type: "effect", job: message.job, id: 8, method: "notify", args: ["saved", "body"] });
    await new Promise(setImmediate);
    worker.emit("message", { type: "result", job: message.job, ok: true });
    await result;
    f.notifications[0].emit("click");
    assert.equal(f.shows, 1);
    assert.deepEqual(worker.messages.at(-1), { type: "notification-click", id: 8 });
    const previous = f.window;
    f.replaceWindow();
    const next = f.execute(),
        active = await f.nextRun();
    previous.webContents.emit("destroyed");
    f.notifications[0].emit("click");
    assert.equal(f.shows, 1);
    assert.equal(worker.kills, 1);
    assert.equal(active.worker.kills, 0);
    active.worker.emit("message", { type: "result", job: active.message.job, ok: true });
    await next;
});

test("worker transport failure rejects the job and releases all reservations", async (t) => {
    const f = fixture(t, { postThrows: true });
    await assert.rejects(f.execute(), /worker stopped/);
    assert.equal(f.workers[0].kills, 1);
    assert.equal(f.timers.size, 0);
});

test("a context RPC admitted before completion still settles without granting later effects", async (t) => {
    const dialogResult = deferred(),
        f = fixture(t, { dialogResult });
    const result = f.execute(),
        { worker, message } = await f.nextRun();
    worker.emit("message", { type: "effect", job: message.job, id: 1, method: "dialog", args: [{}] });
    worker.emit("message", { type: "result", job: message.job, ok: true });
    await result;
    dialogResult.resolve({ response: 0 });
    await new Promise(setImmediate);
    assert.deepEqual(worker.messages.at(-1), { type: "effect-result", id: 1, ok: true, value: { response: 0 } });
    worker.emit("message", { type: "effect", job: message.job, id: 2, method: "dialog", args: [{}] });
    assert.equal(f.dialogs.length, 1);
});

test("replacing the main frame revokes effect permissions before a reload event arrives", async (t) => {
    const f = fixture(t),
        result = f.execute(),
        { worker, message } = await f.nextRun();
    f.window.webContents.mainFrame = {};
    worker.emit("message", { type: "effect", job: message.job, id: 1, method: "dialog", args: [{}] });
    await new Promise(setImmediate);
    assert.equal(f.dialogs.length, 0);
    assert.deepEqual(worker.messages.at(-1), { type: "effect-result", id: 1, ok: false });
    worker.emit("message", { type: "result", job: message.job, ok: true });
    await result;
});

test("saved tray source loads asynchronously and unsupported native effects fail closed", async (t) => {
    const file = path.join(os.tmpdir(), `cfw-tray-source-${process.pid}-${Date.now()}.js`);
    fs.writeFileSync(file, "module.exports.run = () => 'saved tray'");
    t.after(() => fs.rmSync(file, { force: true }));
    const f = fixture(t, { settings: { trayScriptPath: file } });
    const result = f.execute({ scriptType: "tray", trayCode: "renderer supplied" }),
        { worker, message } = await f.nextRun();
    assert.equal(message.trayCode, "module.exports.run = () => 'saved tray'");
    assert.equal(message.trayPath, file);
    worker.emit("message", { type: "effect", job: message.job, id: 3, method: "arbitrary", args: [] });
    await new Promise(setImmediate);
    assert.deepEqual(worker.messages.at(-1), { type: "effect-result", id: 3, ok: false });
    worker.emit("message", { type: "result", job: message.job, ok: true });
    await result;
});
