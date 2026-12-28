"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const root = path.resolve(__dirname, "../../..");
const featureRoot = path.join(root, "app/main/src/main/features");
const mainPath = path.join(root, "app/main/src/main/entry/start-application.js");
const { applicationDialogs } = require("../../main/src/main/core/native/electron-bindings");
const { installApplicationMenu } = require(path.join(featureRoot, "application/install-application-menu"));
const { createWindowBoundsNormalizer } = require(path.join(featureRoot, "window/normalize-window-bounds"));

const calls = [];
const Menu = {
    buildFromTemplate(template) {
        calls.push(["build", template]);
        return { template };
    },
    setApplicationMenu(menu) {
        calls.push(["install", menu]);
    }
};
const menu = installApplicationMenu({
    Menu,
    app: { name: "CFW" },
    shell: { openExternal: (url) => calls.push(["open", url]) },
    requestQuit: () => calls.push(["quit"])
});

assert.equal(menu.template[0].label, "CFW");
assert.equal(calls.at(-1)[0], "install");
const quit = menu.template[0].submenu.find((item) => item.accelerator === "Command+Q");
quit.click();
assert.deepEqual(calls.at(-1), ["quit"]);
const help = menu.template.find((item) => item.role === "help").submenu;
help[0].click();
help[1].click();
assert.deepEqual(calls.slice(-2), [
    ["open", "https://github.com/Fndroid/clash_for_windows_pkg"],
    ["open", "https://docs.cfw.lbyczf.com/"]
]);

const normalize = createWindowBoundsNormalizer({
    screen: {
        getAllDisplays: () => [{ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }],
        getDisplayNearestPoint: (point) => {
            calls.push(["nearest", point]);
            return { bounds: { x: 1920, y: 0, width: 1920, height: 1080 } };
        }
    }
});
assert.deepEqual(normalize({ x: 100, y: 100, width: 800, height: 600 }), { x: 100, y: 100 });
assert.deepEqual(normalize({ x: 5000, y: 5000, width: 800, height: 600 }), { x: 1920, y: 0 });
assert.deepEqual(calls.at(-1), ["nearest", { x: 5000, y: 5000 }]);

// Exercise the real entry composition with native effects replaced by stubs.
// The menu and bounds implementations remain the real feature owners.
let lifecycle,
    closeOnRegistration = false,
    trayActions,
    installedMenu,
    releaseShell,
    windowCreated = false,
    accelerationDisabled = false;
const bounds = [];
const registrations = [];
let closeWindow;
const window = {
    once(event, listener) {
        if (event === "closed") closeWindow = listener;
    },
    getBounds: () => ({ x: 5000, y: 5000, width: 800, height: 600 }),
    setBounds: (value) => bounds.push(value),
    isMaximized: () => false
};
const notice = { type: "error", buttons: ["Retry", "Exit"] };
const noticeReply = Promise.resolve({ response: 1 });
const electron = {
    dialog: {
        showMessageBox(...args) {
            assert.deepEqual(args, [notice], "the startup prompt must not depend on a dashboard window");
            return noticeReply;
        }
    },
    app: {
        name: "CFW",
        getName: () => "Clash for Windows",
        getPath: () => "/tmp/cfw-test",
        isReady: () => false,
        disableHardwareAcceleration() {
            accelerationDisabled = true;
        },
        on() {},
        once() {}
    },
    screen: {
        getAllDisplays: () => [{ bounds: { x: 0, y: 0, width: 1920, height: 1080 } }],
        getDisplayNearestPoint: () => ({ bounds: { x: 1920, y: 0, width: 1920, height: 1080 } })
    },
    Menu: {
        buildFromTemplate: (template) => ({ template }),
        setApplicationMenu: (value) => {
            installedMenu = value;
        }
    },
    shell: {},
    TouchBar: { TouchBarButton: {} }
};
const noEffect = () => undefined;
const exportsByName = {
    DashboardWindowBounds: class {
        async load() {}
        attach() {}
        async flush() {}
    },
    applicationDialogs,
    nativeDialogs: () => ({ showMessageBox: noEffect }),
    installApplicationMenu,
    createWindowBoundsNormalizer: createWindowBoundsNormalizer,
    resolveRuntimePaths: () => ({ staticRoot: "/tmp/static" }),
    createAuthorizedIpcMain: () => ({}),
    createUnsafeUrlPolicy: () => ({}),
    createClashClientRegistry: () => ({ dispose() {}, getClient() {} }),
    createClashApi: () => ({}),
    createShowMainWindow: () => Object.assign(noEffect, { dispose() {} }),
    createTrayIconController: () => ({ setTray() {} }),
    createNetworkChangeMonitor: () => ({}),
    registerWlanStatus: () => noEffect,
    registerApplicationCapabilities: () => registrations.push("capabilities"),
    registerDownloadIpc: () => registrations.push("download"),
    registerPowerMonitor: () => registrations.push("power"),
    registerMainWindowLifecycle: () => registrations.push("window"),
    createMainWindow: () => window,
    createTrayState: () => ({ language: 1 }),
    createContextMenuBuilder: (options) => {
        trayActions = options.actions;
        return noEffect;
    },
    createTrayLifecycle: () => ({ create() {}, getOpenMenu() {} }),
    buildStaticTrayMenu: () => ({}),
    createTrayProxyProgress: () => ({ dispose() {} }),
    registerSpeedIndicator: () => ({}),
    registerAppLifecycle: (options) => {
        lifecycle = options;
        return { closed: closeOnRegistration };
    },
    createTranslator: () => ({}),
    getSystemLanguage: () => 1,
    initialLanguageIndex: () => 1
};
const featureExports = new Proxy({}, { get: (_, key) => exportsByName[key] || noEffect });
const entryModule = { exports: {} };
const load = (name) => {
    if (name === "electron") return electron;
    if (name === "../../shared/core/ipc/contracts") return require("../../main/src/shared/core/ipc/contracts");
    if (name === "../core/native/ipc-sender") return require("../../main/src/main/core/native/ipc-sender");
    if (name === "../core/native/quit-cleanup") return require("../../main/src/main/core/native/quit-cleanup");
    if (name === "../features/application/fix-shell-path")
        return () =>
            new Promise((resolve) => {
                releaseShell = resolve;
            });
    if (name === "../features/window/create-main-window")
        return {
            createMainWindow: ({ dialog, showStartupNotice }) => {
                assert.equal(dialog.showMessageBox, noEffect);
                assert.equal(showStartupNotice(notice), noticeReply);
                windowCreated = true;
                return window;
            }
        };
    if (name.startsWith(".") || name === "axios") return featureExports;
    return require(name);
};
vm.runInNewContext(
    fs.readFileSync(mainPath, "utf8"),
    {
        require: load,
        module: entryModule,
        global: {},
        process: { platform: "linux", arch: "x64", cwd: () => root }
    },
    { filename: mainPath }
);
test("application menu, window actions and late bootstrap complete", { timeout: 5000 }, async () => {
    const started = entryModule.exports.startApplication({ mainDirname: root });
    assert.equal(accelerationDisabled, true);
    assert.ok(lifecycle, "OS event and single-instance handlers are registered before startup IO");
    const ready = lifecycle.createMainWindow();
    assert.equal(windowCreated, false);
    releaseShell();
    await started;
    await ready;
    assert.equal(windowCreated, true);
    assert.equal(installedMenu.template[0].label, "CFW");
    trayActions.moveToNearestMonitor();
    assert.deepEqual(bounds, [{ x: 1920, y: 0 }]);
    const exitSteps = [];
    window.webContents = { send: (channel) => exitSteps.push(channel) };
    electron.app.relaunch = () => exitSteps.push("relaunch");
    electron.app.quit = () => exitSteps.push(electron.app.isQuiting ? "quit" : "hide");
    trayActions.requestQuit();
    assert.deepEqual(exitSteps, ["app-exit"]);
    assert.equal(Boolean(electron.app.isQuiting), false);
    trayActions.restart();
    assert.deepEqual(exitSteps, ["app-exit", "relaunch", "quit"]);
    electron.app.isQuiting = false;
    trayActions.forceQuit();
    assert.deepEqual(exitSteps, ["app-exit", "relaunch", "quit", "quit"]);
    electron.app.isQuiting = false;
    closeWindow();
    await lifecycle.createMainWindow();
    assert.deepEqual(registrations, ["window", "download", "capabilities", "power", "window"]);
    // Late bootstrap still installs lifecycle hooks, but Electron rejects accelerator changes.
    electron.app.isReady = () => true;
    electron.app.disableHardwareAcceleration = () => {
        throw Error("too late");
    };
    // The entry captures registerAppLifecycle once when the module loads.
    const firstLifecycle = lifecycle;
    closeOnRegistration = true;
    await entryModule.exports.startApplication({ mainDirname: root });
    assert.notEqual(lifecycle, firstLifecycle);
    assert.equal(typeof lifecycle.createMainWindow, "function");
    console.log("application menu smoke: PASS");
});
