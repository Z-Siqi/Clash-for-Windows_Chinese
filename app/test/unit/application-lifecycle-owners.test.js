"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { registerAppLifecycle } = require("../../main/src/main/features/application/register-app-lifecycle");
const { UnsafeUrlPolicy } = require("../../main/src/main/features/security/unsafe-url-policy");

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}
function dashboard(loading = false) {
    let currentLoading = loading;
    const messages = [],
        calls = [];
    const webContents = Object.assign(new EventEmitter(), {
        mainFrame: {},
        send: (...args) => messages.push(args),
        isLoadingMainFrame: () => currentLoading
    });
    return {
        webContents,
        messages,
        calls,
        isDestroyed: () => false,
        isMinimized: () => true,
        restore() {
            calls.push("restore");
        },
        loaded() {
            currentLoading = false;
            webContents.emit("did-finish-load");
        }
    };
}
function fixture(options = {}) {
    const app = new EventEmitter(),
        calls = [],
        dialogs = [],
        trusts = [];
    let window = options.window;
    Object.assign(app, {
        setAppUserModelId() {},
        setAsDefaultProtocolClient() {},
        setName() {},
        setAboutPanelOptions() {},
        requestSingleInstanceLock: () => options.lock !== false,
        quit() {
            calls.push("quit");
        }
    });
    const ipc = {};
    const owner = registerAppLifecycle({
        ipcMain: options.ready
            ? {
                  on(channel, listener) {
                      ipc[channel] = listener;
                  }
              }
            : undefined,
        app,
        getMainWindow: () => window,
        createMainWindow() {
            calls.push("create");
            window = dashboard(options.loading);
        },
        initializeLogging() {
            calls.push("logging");
        },
        registerShutdown() {
            calls.push("shutdown");
        },
        showMainWindow() {
            calls.push("show");
        },
        unsafeUrlPolicy: options.policy || { allowsCertificate: () => false },
        dialog: {
            async showMessageBox(value) {
                dialogs.push(value);
                if (options.rejectDialog) throw Error("fixture native failure");
                return options.response ? options.response.promise : { response: 1 };
            },
            async showCertificateTrustDialog(target, value) {
                trusts.push({ target, value });
                if (options.rejectTrust) throw Error("fixture trust failure");
            }
        }
    });
    return {
        app,
        calls,
        dialogs,
        trusts,
        owner,
        announce(event) {
            return ipc["application-ready"](
                event || { sender: window.webContents, senderFrame: window.webContents.mainFrame }
            );
        },
        get window() {
            return window;
        },
        replace(value) {
            window = value;
        },
        certificate(callback) {
            return app.listeners("certificate-error")[0](
                {
                    preventDefault() {
                        calls.push("prevent");
                    }
                },
                window?.webContents,
                "https://fixture.invalid/resource",
                "ERR_CERT",
                { fixture: true },
                callback
            );
        }
    };
}

test("protocol URLs received before ready wait for the dashboard to finish loading", () => {
    const f = fixture({ loading: true });
    let prevented = 0;
    f.app.emit(
        "open-url",
        {
            preventDefault() {
                prevented++;
            }
        },
        "clash://fixture/first"
    );
    assert.equal(prevented, 1);
    assert.equal(f.window, undefined);
    f.app.emit("ready");
    f.app.emit("ready");
    assert.deepEqual(f.calls, ["logging", "shutdown", "create"]);
    assert.deepEqual(f.window.messages, []);
    f.window.loaded();
    assert.deepEqual(f.window.messages, [["app-open", ["clash://fixture/first"]]]);
    f.owner.close();
});

test("startup protocol delivery is bounded and snapshots second-instance arguments", () => {
    const f = fixture();
    for (let index = 0; index < 20; index++) f.app.emit("open-url", null, `clash://fixture/${index}`);
    const args = ["clash://fixture/second"];
    f.app.emit("second-instance", null, args);
    args[0] = "changed";
    f.app.emit("ready");
    assert.equal(f.window.messages.length, 16);
    assert.deepEqual(f.window.messages[0], ["app-open", ["clash://fixture/5"]]);
    assert.deepEqual(f.window.messages.at(-1), ["app-open", ["clash://fixture/second"]]);
    assert.deepEqual(f.window.calls, ["restore"]);
    assert.equal(f.calls.at(-1), "show");
    f.owner.close();
});

test("an old loading window cannot receive queued links after the dashboard is replaced", () => {
    const old = dashboard(true),
        f = fixture({ window: old });
    f.app.emit("open-url", null, "clash://fixture/current");
    const replacement = dashboard();
    f.replace(replacement);
    old.loaded();
    assert.deepEqual(old.messages, []);
    assert.deepEqual(replacement.messages, [["app-open", ["clash://fixture/current"]]]);
    f.owner.close();
});

test("quit retires queued URLs and delayed loading, ready and activation events", () => {
    const f = fixture({ loading: true });
    f.app.emit("ready");
    f.app.emit("open-url", null, "clash://fixture/retired");
    f.app.emit("will-quit");
    const calls = f.calls.slice();
    f.window.loaded();
    f.app.emit("activate");
    f.app.emit("ready");
    assert.deepEqual(f.calls, calls);
    assert.deepEqual(f.window.messages, []);
});

test("a denied single-instance lock installs no later window-creating handlers", () => {
    const f = fixture({ lock: false });
    assert.deepEqual(f.calls, ["quit"]);
    assert.deepEqual(f.app.eventNames(), []);
    f.app.emit("activate");
    f.app.emit("ready");
    assert.deepEqual(f.calls, ["quit"]);
});

test("denied instances never register the protocol", () => {
    const app = new EventEmitter();
    Object.assign(app, {
        setAppUserModelId() {},
        setName() {},
        setAboutPanelOptions() {},
        requestSingleInstanceLock: () => false,
        setAsDefaultProtocolClient: () => assert.fail("secondary instance registered protocol"),
        quit() {}
    });
    registerAppLifecycle({ app });
});

function delayedStartup(createMainWindow) {
    const app = new EventEmitter();
    const calls = [];
    Object.assign(app, {
        setAppUserModelId() {},
        setName() {},
        setAboutPanelOptions() {},
        setAsDefaultProtocolClient() {},
        requestSingleInstanceLock: () => true,
        quit: () => calls.push("quit")
    });
    const owner = registerAppLifecycle({
        app,
        getMainWindow: () => undefined,
        createMainWindow: () => createMainWindow(calls),
        showMainWindow: () => calls.push("show"),
        initializeLogging: () => calls.push("logging"),
        registerShutdown: () => calls.push("shutdown"),
        onStartupError: (error) => calls.push(error)
    });
    return { app, calls, owner };
}

test("ready and repeated activation share one delayed window creation", async () => {
    const pending = deferred();
    const f = delayedStartup((calls) => {
        calls.push("create");
        return pending.promise;
    });
    f.app.emit("ready");
    f.app.emit("activate");
    f.app.emit("activate");
    f.app.emit("ready");
    assert.deepEqual(f.calls, ["logging", "shutdown", "create"]);
    pending.resolve();
    await new Promise(setImmediate);
    assert.deepEqual(f.calls, ["logging", "shutdown", "create", "show"]);
    f.owner.close();
});

test("quit fences pending startup and failures settle through one error handler", async () => {
    const pending = deferred();
    const f = delayedStartup((calls) => {
        calls.push("create");
        return pending.promise;
    });
    f.app.emit("ready");
    f.app.emit("activate");
    f.app.emit("before-quit");
    pending.resolve();
    await new Promise(setImmediate);
    assert.deepEqual(f.calls, ["logging", "shutdown", "create"]);
    const failure = Error("fixture startup failure");
    for (const create of [
        () => {
            throw failure;
        },
        () => Promise.reject(failure)
    ]) {
        const failed = delayedStartup(create);
        failed.app.emit("ready");
        await new Promise(setImmediate);
        failed.app.emit("activate");
        assert.deepEqual(failed.calls, ["logging", "shutdown", failure]);
        assert.equal(failed.owner.closed, true);
    }
});

test("a cancelled quit with a live window leaves activation available", () => {
    const f = fixture();
    f.app.emit("ready");
    f.app.emit("before-quit");
    assert.equal(f.owner.closed, false);
    f.app.emit("activate");
    assert.equal(f.calls.at(-1), "show");
    f.owner.close();
});

test("activation presents a recreated dashboard", async () => {
    const pending = deferred();
    const f = delayedStartup(() => pending.promise);
    f.app.emit("ready");
    pending.resolve();
    await new Promise(setImmediate);
    f.app.emit("activate");
    await new Promise(setImmediate);
    assert.deepEqual(f.calls, ["logging", "shutdown", "show"]);
    f.owner.close();
});

test("untrusted certificate callbacks settle before native UI and quit fences trust effects", async () => {
    const response = deferred(),
        f = fixture({ response, window: dashboard() }),
        decisions = [];
    const pending = f.certificate((value) => decisions.push(value));
    assert.deepEqual(decisions, [false]);
    assert.equal(f.dialogs.length, 1);
    f.app.emit("will-quit");
    response.resolve({ response: 0 });
    await pending;
    assert.deepEqual(decisions, [false]);
    assert.equal(f.trusts.length, 0);
});

test("failed native certificate prompts still deny once without reporting native error objects", async (t) => {
    const { applicationConsole } = require("../../main/src/main/core/native/application-console");
    t.mock.method(applicationConsole, "error", () => assert.fail("Native request details must not be logged"));
    t.mock.method(console, "error", () => assert.fail("Native request details must not be logged"));
    const f = fixture({ rejectDialog: true, window: dashboard() }),
        decisions = [];
    await f.certificate((value) => decisions.push(value));
    assert.deepEqual(decisions, [false]);
    assert.equal(f.trusts.length, 0);
    f.owner.close();
    const trust = fixture({
        rejectTrust: true,
        window: dashboard(),
        response: { promise: Promise.resolve({ response: 0 }) }
    });
    await trust.certificate((value) => decisions.push(value));
    assert.deepEqual(decisions, [false, false]);
    trust.owner.close();
});

test("replacing the native window prevents an old certificate prompt from opening trust UI", async () => {
    const response = deferred(),
        f = fixture({ response, window: dashboard() }),
        decisions = [];
    const pending = f.certificate((value) => decisions.push(value));
    f.replace(dashboard());
    response.resolve({ response: 0 });
    await pending;
    assert.equal(f.trusts.length, 0);
    assert.deepEqual(decisions, [false]);
    f.owner.close();
});

test("only an explicit exception grants a request and a failed policy grants nothing", async () => {
    const f = fixture({ window: dashboard(), policy: { allowsCertificate: () => true } }),
        decisions = [];
    await f.certificate((value) => decisions.push(value));
    assert.deepEqual(decisions, [true]);
    assert.deepEqual(f.calls, ["prevent"]);
    assert.equal(f.dialogs.length, 0);
    f.owner.close();
    await f.certificate((value) => decisions.push(value));
    assert.deepEqual(decisions, [true, false]);
    const failed = fixture({
        window: dashboard(),
        policy: {
            allowsCertificate() {
                throw Error("fixture policy failure");
            }
        }
    });
    await failed.certificate((value) => decisions.push(value));
    assert.deepEqual(decisions, [true, false, false]);
    failed.owner.close();
});

test("certificate and external HTTP exceptions belong to their publishing main frame", () => {
    let window = dashboard();
    const policy = new UnsafeUrlPolicy({ getMainWindow: () => window });
    const update = () =>
        policy.update(
            { sender: window.webContents, senderFrame: window.webContents.mainFrame },
            ["https://fixture.invalid/exact"],
            [],
            true
        );
    update();
    assert.equal(policy.allowsCertificate("https://fixture.invalid/exact", window.webContents), true);
    assert.equal(policy.allowsExternalHttp(), true);
    window.webContents.mainFrame = {};
    assert.equal(policy.allowsCertificate("https://fixture.invalid/exact", window.webContents), false);
    assert.equal(policy.allowsExternalHttp(), false);
    update();
    assert.equal(policy.allowsExternalHttp(), true);
    window.webContents.emit("did-start-navigation", {}, "file:///fixture#/settings", true, true);
    assert.equal(policy.allowsExternalHttp(), true);
    window.webContents.emit("did-start-navigation", {}, "file:///fixture", false, true);
    assert.equal(policy.allowsExternalHttp(), false);
    assert.equal(policy.allowsCertificate("https://fixture.invalid/exact", window.webContents), false);
    update();
    const old = window;
    window = dashboard();
    assert.equal(policy.allowsExternalHttp(), false);
    assert.equal(policy.allowsCertificate("https://fixture.invalid/exact", old.webContents), false);
    update();
    assert.equal(policy.allowsExternalHttp(), true);
    old.webContents.emit("destroyed");
    assert.equal(policy.allowsExternalHttp(), true, "a retired owner's events cannot clear the replacement's grants");
});

test("production protocol delivery waits for authenticated listener readiness and delivers once", () => {
    const f = fixture({ ready: true, loading: true });
    f.app.emit("open-url", null, "clash://fixture/startup");
    f.app.emit("ready");
    f.window.loaded();
    assert.deepEqual(f.window.messages, []);
    f.announce({ sender: {}, senderFrame: f.window.webContents.mainFrame });
    f.announce({ sender: f.window.webContents, senderFrame: {} });
    assert.deepEqual(f.window.messages, []);
    f.announce();
    f.announce();
    assert.deepEqual(f.window.messages, [["app-open", ["clash://fixture/startup"]]]);
    f.owner.close();
});

test("readiness from an earlier frame cannot release links for a reloading dashboard", () => {
    const window = dashboard(),
        f = fixture({ ready: true, window });
    f.announce();
    f.app.emit("open-url", null, "clash://fixture/first");
    assert.equal(window.messages.length, 1);
    const previous = window.webContents.mainFrame;
    window.webContents.emit("did-start-navigation", {}, "file:///fixture", false, true);
    window.webContents.mainFrame = {};
    f.app.emit("open-url", null, "clash://fixture/reload");
    f.announce({ sender: window.webContents, senderFrame: previous });
    window.loaded();
    assert.equal(window.messages.length, 1);
    f.announce();
    f.announce();
    window.loaded();
    assert.deepEqual(window.messages, [
        ["app-open", ["clash://fixture/first"]],
        ["app-open", ["clash://fixture/reload"]]
    ]);
    f.owner.close();
    f.announce();
    assert.equal(window.messages.length, 2);
});

test("authenticated listener readiness survives route navigation without requiring a second startup signal", () => {
    const f = fixture({ ready: true });
    f.app.emit("ready");
    f.announce();
    f.window.webContents.emit("did-start-loading");
    f.window.webContents.emit("did-start-navigation", {}, "file:///fixture#/settings", true, true);
    f.app.emit("open-url", null, "clash://fixture/after-route");
    assert.deepEqual(f.window.messages, [["app-open", ["clash://fixture/after-route"]]]);
    f.owner.close();
});

test("a replaced document cannot use a pending certificate prompt even with the same native frame object", async () => {
    const response = deferred(),
        window = dashboard(),
        decisions = [];
    const f = fixture({ response, window });
    const deciding = f.certificate((value) => decisions.push(value));
    assert.deepEqual(decisions, [false]);
    window.webContents.emit("did-start-navigation", {}, "file:///fixture", false, true);
    response.resolve({ response: 0 });
    await deciding;
    assert.deepEqual(f.trusts, []);
    f.owner.close();
});
