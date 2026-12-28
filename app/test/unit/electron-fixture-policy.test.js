"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const yaml = require("../../main/node_modules/yaml");
const { createFixturePolicy } = require("../fixtures/electron-security-smoke/fixture-policy");
const { dashboardNavigation } = require("../fixtures/electron-security-smoke/dashboard-navigation");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");

test("dashboard smoke rejects unrelated handoffs during cancellation, duplicates and extra parameters", async () => {
    const root = "https://yacd.haishan.me/";
    function prompt(language, address) {
        const labels = createTranslator(language);
        return {
            cancelId: 0,
            defaultId: 0,
            message: labels.confirmDashboard({ url: root }),
            detail: labels.dashboardPrivacy({ address })
        };
    }
    const requested = "http://127.0.0.1:9090";
    for (const language of [0, 1]) {
        for (const invalid of [
            "127.0.0.1:9090",
            "https://127.0.0.1:9090",
            "http://127.0.0.1:9090?extra",
            "http://127.0.0.1:9090#extra",
            "http://127.0.0.1:0",
            "http://127.0.0.1:65536",
            "http://127.0.0.1:9091",
            "http://127.0.0.1:9090.5",
            "http://127.0.0.1:9090.invalid",
            "http://127.0.0.1:9090/",
            "http://127.0.0.1:9090 http://127.0.0.1:9091"
        ])
            assert.throws(() => dashboardNavigation().confirm(prompt(language, invalid), 9090));
        assert.throws(() =>
            dashboardNavigation().confirm(
                { ...prompt(language, requested), detail: prompt(1 - language, requested).detail },
                9090
            )
        );
        for (const port of [1, 65535, 9090, 0, 65536, 9090.5]) {
            const confirm = () => dashboardNavigation().confirm(prompt(language, "http://127.0.0.1:" + port), port);
            if ([1, 65535, 9090].includes(port)) assert.equal(confirm().response, 0);
            else assert.throws(confirm);
        }
    }
    const options = prompt(1, requested);
    for (const scenario of ["cancel", "other", "duplicate", "query", "fragment", "valid"]) {
        const probe = dashboardNavigation();
        assert.equal(probe.confirm(options, 9090).response, 0);
        if (scenario === "cancel") await probe.openExternal("https://other.invalid/");
        assert.equal(probe.confirm(options, 9090).response, 1);
        if (scenario === "other") await probe.openExternal("https://other.invalid/");
        if (scenario === "duplicate") await probe.openExternal(root);
        await probe.openExternal(root + (scenario === "fragment" ? "#extra" : scenario === "query" ? "?extra" : ""));
        assert.equal(probe.verified(), scenario === "valid");
    }
});

function setup(t, app = {}) {
    const temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-fixture-policy-"));
    t.after(() => fs.rmSync(temporaryRoot, { recursive: true, force: true }));
    const handles = new Map(),
        sent = [],
        killed = [];
    const electron = {
        app: Object.assign(app, { getVersion: () => "1.0.0" }),
        BrowserWindow: class {},
        ipcMain: { handle: (name, fn) => handles.set(name, fn), on() {} },
        utilityProcess: { fork: () => ({ postMessage: (value) => sent.push(value), kill: () => killed.push(true) }) }
    };
    const allowedWorkerMessages = new WeakSet(),
        applicationRoot = path.resolve("application");
    const policy = createFixturePolicy({
        electron,
        fs,
        path,
        yaml,
        temporaryRoot,
        applicationRoot,
        allowedWorkerMessages,
        getProfileUrl: () => "http://127.0.0.1:7890/profile.yaml"
    });
    policy.installIpcPolicy();
    return { policy, electron, handles, sent, killed, temporaryRoot, applicationRoot, allowedWorkerMessages };
}

test("GUI policy refuses external and aliased repository targets before protected code runs", (t) => {
    const h = setup(t);
    let calls = 0;
    h.electron.ipcMain.handle("profile-directory", () => {
        calls++;
    });
    const run = h.handles.get("profile-directory");
    run({}, "prepare", { home: h.temporaryRoot, directory: path.join(h.temporaryRoot, "profiles") });
    assert.equal(calls, 1);
    const alias = path.join(h.temporaryRoot, "outside-alias");
    fs.symlinkSync(path.dirname(h.temporaryRoot), alias, process.platform === "win32" ? "junction" : "dir");
    assert.throws(() => h.policy.temporaryPath(alias), /escaping filesystem alias/);
    assert.throws(() => run({}, "prepare", { directory: path.dirname(h.temporaryRoot) }), /outside its temporary/);
    assert.throws(
        () => h.policy.validatePaths({ settings: { profilePath: path.dirname(h.temporaryRoot) } }),
        /outside its temporary/
    );
    assert.equal(calls, 1);
    h.electron.ipcMain.handle("app", () => ({ portableDataExists: true }));
    assert.equal(h.handles.get("app")({}, "getRuntimeInfo").portableDataExists, false);
});

test("GUI policy simulates native Electron effects and blocks backend network escape", (t) => {
    const h = setup(t),
        adapter = h.policy.adapter;
    adapter.globalShortcut.register("F1", () => {});
    assert.equal(adapter.globalShortcut.isRegistered("F1"), true);
    adapter.globalShortcut.unregisterAll();
    assert.equal(adapter.globalShortcut.isRegistered("F1"), false);
    new adapter.Notification({ title: "fixture" }).show();
    assert.throws(() => adapter.autoUpdater, /unavailable/);
    assert.throws(() => adapter.app.setUserTasks, /unavailable/);
    h.electron.app.name = "Fixture application";
    assert.equal(adapter.app.name, "Fixture application");
    assert.throws(() => {
        adapter.app.name = "changed";
    }, TypeError);
    h.electron.app.commandLine = { getSwitchValue: (name) => (name === "ozone-platform" ? "wayland" : "") };
    assert.equal(adapter.app.commandLine.getSwitchValue("ozone-platform"), "wayland");
    assert.throws(() => adapter.app.commandLine.appendSwitch, /unavailable/);
    assert.throws(() => adapter.app.commandLine.getSwitchValue("other-switch"), /platform capability/);
    assert.throws(() => adapter.dialog.showErrorBox, /unavailable/);
    for (const name of ["dhcp", "start-download", "public-content", "core-config", "user-processes-start"])
        h.electron.ipcMain.handle(name, () => assert.fail("real backend must not run"));
    assert.equal(h.handles.get("user-processes-start")({}, path.dirname(h.temporaryRoot)), 0);
    assert.throws(() => h.handles.get("dhcp")({}, "start"), /unavailable/);
    assert.throws(() => h.handles.get("start-download")({}, "https://example.invalid/file.exe"), /unavailable/);
    assert.throws(() => h.handles.get("core-config")({}, "update-geoip", { home: h.temporaryRoot }), /unavailable/);
    assert.equal(h.handles.get("public-content")({}, "update").data.tag_name, "1.0.0");
});

test("the GUI fixture exposes only the real will-quit order for startup cleanup", (t) => {
    const { groupQuitCleanups, registerQuitCleanup } = require("../../main/src/main/core/native/quit-cleanup");
    const native = new EventEmitter();
    const { app } = setup(t, native).policy.adapter;
    const order = [];
    groupQuitCleanups(app, () => {
        registerQuitCleanup(app, () => order.push("first"));
        registerQuitCleanup(app, () => order.push("second"));
        native.once("will-quit", () => order.push("native"));
        registerQuitCleanup(app, () => order.push("last"));
    });
    assert.equal(native.listenerCount("will-quit"), 3);
    assert.deepEqual(app.listeners("will-quit"), native.listeners("will-quit"));
    assert.throws(() => app.listeners("before-quit"), /will-quit/);
    assert.throws(() => app.listeners("ready"), /will-quit/);
    assert.throws(() => app.rawListeners, /unavailable/);
    native.emit("will-quit");
    native.emit("will-quit");
    assert.deepEqual(order, ["first", "second", "native", "last"]);
    assert.deepEqual(app.listeners("will-quit"), []);
});

test("fixture surfaces cover production app and Electron reads across platform branches", (t) => {
    const { adapter } = setup(t).policy;
    const parser = require("@babel/parser");
    function walk(node) {
        if (!node || typeof node !== "object") return;
        if (
            ["MemberExpression", "OptionalMemberExpression"].includes(node.type) &&
            node.object?.type === "Identifier" &&
            !node.computed
        ) {
            if (node.object.name === "app")
                assert.doesNotThrow(
                    () => adapter.app[node.property.name],
                    `missing app capability: ${node.property.name}`
                );
            if (node.object.name === "electron")
                assert.doesNotThrow(
                    () => adapter[node.property.name],
                    `missing Electron capability: ${node.property.name}`
                );
        }
        for (const value of Object.values(node)) {
            if (Array.isArray(value)) value.forEach(walk);
            else if (value?.type) walk(value);
        }
    }
    function scan(directory) {
        for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
            const file = path.join(directory, entry.name);
            if (entry.isDirectory()) scan(file);
            else if (file.endsWith(".js")) walk(parser.parse(fs.readFileSync(file, "utf8")));
        }
    }
    scan(path.resolve(__dirname, "../../main/src/main"));
    walk(parser.parse(fs.readFileSync(path.resolve(__dirname, "../../main/src/shared/core/i18n/language.js"), "utf8")));
});

test("native GUI exports stay lazy until ordinary production startup requests them", (t) => {
    const h = setup(t);
    let reads = 0;
    Object.defineProperty(h.electron, "screen", {
        get() {
            reads++;
            return { ready: true };
        }
    });
    const second = createFixturePolicy({
        electron: h.electron,
        fs,
        path,
        yaml,
        temporaryRoot: h.temporaryRoot,
        applicationRoot: h.applicationRoot,
        allowedWorkerMessages: h.allowedWorkerMessages,
        getProfileUrl: () => "loopback"
    });
    assert.equal(reads, 0, "preflight must not initialize Electron screen before app readiness");
    assert.equal(second.adapter.screen.ready, true);
    assert.equal(reads, 1);
});

test("real utility probes accept only fixed code and temporary paths; parsers stay declarative and loopback", (t) => {
    const h = setup(t),
        script = h.policy.utilityProcess.fork(path.join(h.applicationRoot, "src/workers/utility/script-worker.js"));
    assert.throws(() => script.postMessage({ mixinCode: "untrusted" }), /untrusted dynamic code/);
    assert.equal(h.killed.length, 1);
    const safe = { home: h.temporaryRoot, payload: { output: path.join(h.temporaryRoot, "result") } };
    h.allowedWorkerMessages.add(safe);
    script.postMessage(safe);
    const escape = { home: path.dirname(h.temporaryRoot) };
    h.allowedWorkerMessages.add(escape);
    assert.throws(() => script.postMessage(escape), /outside its temporary/);
    const profile = h.policy.utilityProcess.fork(path.join(h.applicationRoot, "src/workers/utility/profile-worker.js"));
    const job = {
        type: "download",
        url: "http://127.0.0.1:7890/profile.yaml",
        app: { clashPath: h.temporaryRoot, profilesPath: h.temporaryRoot, settings: {} }
    };
    profile.postMessage(job);
    assert.throws(() => profile.postMessage({ ...job, url: "https://example.invalid/profile" }), /loopback/);
    assert.throws(
        () =>
            profile.postMessage({
                ...job,
                app: { ...job.app, settings: { profileParsersText: "parsers: [{ code: malicious }]" } }
            }),
        /executable profile parsers/
    );
    assert.equal(h.sent.length, 2);
});
