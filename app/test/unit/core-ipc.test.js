"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "../../..");
const isolatedRoot = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "cfw-core-ipc-"));
const settingsHome = path.join(isolatedRoot, ".config", "clash");
fs.mkdirSync(settingsHome, { recursive: true });
const featureRoot = path.join(root, "app/main/src/main/features");
const { registerApplicationCapabilities } = require(
    path.join(root, "app/main/src/main/entry/register-application-capabilities")
);
const { registerDownloadIpc } = require(path.join(featureRoot, "download/register-download-ipc"));
const { registerMainWindowLifecycle } = require(path.join(featureRoot, "window/register-main-window-lifecycle"));

async function main() {
    const handlers = new Map();
    const ipcListeners = new Map();
    const themeListeners = new Map();
    const sessionListeners = new Map();
    const windowListeners = new Map();
    const calls = [];
    const sent = [];
    let shortcutCallback;

    const ipcMain = {
        handle(channel, handler) {
            assert.equal(handlers.has(channel), false, `duplicate IPC handler: ${channel}`);
            handlers.set(channel, handler);
        },
        on(channel, listener) {
            assert.equal(ipcListeners.has(channel), false, `duplicate IPC listener: ${channel}`);
            ipcListeners.set(channel, listener);
        }
    };

    let maximized = true;
    let pinned = false;
    const mainWindow = {
        on(event, callback) {
            windowListeners.set(event, callback);
        },
        webContents: {
            mainFrame: {},
            isDestroyed: () => false,
            send(...args) {
                sent.push(args);
            },
            toggleDevTools() {
                calls.push(["toggleDevTools"]);
                return "devtools";
            },
            downloadURL: operation("downloadURL"),
            session: {
                on(event, callback) {
                    sessionListeners.set(event, callback);
                }
            }
        },
        isMaximized() {
            return maximized;
        },
        isFullScreen: () => false,
        unmaximize() {
            maximized = false;
            calls.push(["unmaximize"]);
            return "unmaximized";
        },
        close: operation("close"),
        blur: operation("blur"),
        hide: operation("hide"),
        minimize: operation("minimize"),
        maximize: operation("maximize"),
        setAlwaysOnTop: (value) => {
            calls.push(["setAlwaysOnTop", value]);
            pinned = value;
        },
        isAlwaysOnTop: () => pinned,
        isVisible: operation("isVisible"),
        setFullScreen: operation("setFullScreen"),
        reload: operation("reload")
    };

    const app = {
        commandLine: { getSwitchValue: () => "x11" },
        once() {},
        isQuiting: false,
        isPackaged: true,
        dock: {
            show: operation("dock-show"),
            hide: operation("dock-hide")
        },
        getPath(name) {
            if (name === "home") return isolatedRoot;
            if (name === "exe") return path.join(isolatedRoot, "app.exe");
            return operation("getPath")(name);
        },
        getAppPath: operation("getAppPath"),
        getName: operation("getName"),
        getVersion: operation("getVersion"),
        setLoginItemSettings: operation("setLoginItemSettings"),
        relaunch: operation("relaunch"),
        exit: operation("exit"),
        quit: operation("quit")
    };
    const dialog = {
        showMessageBox: operation("showMessageBox"),
        showOpenDialogSync: operation("showOpenDialogSync")
    };
    const globalShortcut = {
        register(accelerator, callback) {
            calls.push(["register", accelerator]);
            shortcutCallback = callback;
            return true;
        },
        unregister: operation("unregister"),
        isRegistered: operation("isRegistered"),
        unregisterAll: operation("unregisterAll")
    };
    const nativeTheme = {
        shouldUseDarkColors: false,
        on(event, callback) {
            themeListeners.set(event, callback);
        }
    };
    const powerSaveBlocker = {
        start: operation("power-start"),
        stop: operation("power-stop")
    };
    const clipboard = {
        readText: () => "clipboard-value",
        writeText: operation("clipboard-write")
    };

    registerApplicationCapabilities({
        ipcMain,
        app,
        dialog,
        globalShortcut,
        nativeTheme,
        powerSaveBlocker,
        clipboard,
        getMainWindow: () => mainWindow
    });
    registerDownloadIpc({
        ipcMain,
        platform: "win32",
        getMainWindow: () => mainWindow,
        app: { getPath: () => "C:/temp" },
        fs: {
            promises: {
                mkdtemp: async () => "C:/temp/private-update",
                lstat: async (file) => ({
                    dev: 1n,
                    ino: file.endsWith("private-update") ? 1n : 2n,
                    isFile: () => !file.endsWith("private-update"),
                    isDirectory: () => file.endsWith("private-update"),
                    isSymbolicLink: () => false
                }),
                rm: async () => {},
                rmdir: async () => {}
            }
        },
        path
    });
    registerMainWindowLifecycle({
        mainWindow,
        app,
        globalShortcut,
        getTray: () => ({}),
        platform: "win32"
    });

    assert.deepEqual([...handlers.keys()].sort(), [
        "app",
        "cfw-repository",
        "clipboard",
        "dialog",
        "globalShortcut",
        "native-admin",
        "nativeTheme",
        "network-info",
        "powerSaveBlocker",
        "profile-directory",
        "profile-files",
        "profiles-repository",
        "start-download",
        "webContent",
        "window"
    ]);

    assert.equal(await invoke("app", "isPackaged"), true);
    assert.equal(await invoke("app", "getPath", "temp"), "getPath-result");
    assert.deepEqual(calls.at(-1), ["getPath", "temp"]);
    assert.equal(await invoke("app", "exit", 7), "exit-result");
    assert.deepEqual(calls.slice(-2), [["unmaximize"], ["exit", 7]]);
    ipcListeners.get("cleanup-done")({ sender: mainWindow.webContents, senderFrame: mainWindow.webContents.mainFrame });
    assert.equal(app.isQuiting, true);
    assert.deepEqual(calls.at(-1), ["quit"]);

    assert.equal(await invoke("window", "setAlwaysOnTop", true), true);
    assert.deepEqual(calls.at(-1), ["setAlwaysOnTop", true]);
    assert.equal(await invoke("webContent", "toggleDevTools"), "devtools");

    assert.equal(await invoke("dialog", "showMessageBox", { title: "test" }), "showMessageBox-result");
    assert.deepEqual(calls.at(-1), ["showMessageBox", mainWindow, { buttons: ["OK"], title: "test" }]);

    assert.equal(await invoke("globalShortcut", "register", "Ctrl+Shift+X"), true);
    shortcutCallback();
    assert.deepEqual(sent.at(-1), ["shortcut-pressed", "Ctrl+Shift+X"]);

    assert.equal(await invoke("nativeTheme", "shouldUseDarkColors"), false);
    nativeTheme.shouldUseDarkColors = true;
    themeListeners.get("updated")();
    assert.deepEqual(sent.at(-1), ["native-theme-updated", true]);

    assert.equal(await invoke("powerSaveBlocker", "start", "prevent-app-suspension"), "power-start-result");
    assert.deepEqual(calls.at(-1), ["power-start", "prevent-app-suspension"]);

    const readClipboardEvent = { sender: mainWindow.webContents, senderFrame: mainWindow.webContents.mainFrame };
    assert.equal(await handlers.get("clipboard")(readClipboardEvent, "readText"), "clipboard-value");
    await handlers.get("clipboard")(
        { sender: mainWindow.webContents, senderFrame: mainWindow.webContents.mainFrame },
        "writeText",
        "copy me"
    );
    assert.deepEqual(calls.at(-1), ["clipboard-write", "copy me"]);

    const updateUrl = "https://github.com/Z-Siqi/Clash-for-Windows_Chinese/releases/download/v1/update.exe";
    const updateTarget = await handlers.get("start-download")(
        { sender: mainWindow.webContents, senderFrame: mainWindow.webContents.mainFrame },
        updateUrl
    );
    assert.deepEqual(calls.at(-1), ["downloadURL", updateUrl]);
    const itemListeners = new Map();
    const downloadItem = {
        setSavePath: operation("setSavePath"),
        on(event, callback) {
            itemListeners.set(event, callback);
        },
        once(event, callback) {
            itemListeners.set(event, callback);
        },
        isPaused: () => false,
        getReceivedBytes: () => 25,
        getTotalBytes: () => 100,
        getURLChain: () => [updateUrl]
    };
    mainWindow.webContents.isDestroyed = () => false;
    sessionListeners.get("will-download")(null, downloadItem, mainWindow.webContents);
    assert.deepEqual(calls.at(-1), ["setSavePath", updateTarget]);
    itemListeners.get("updated")(null, "progressing");
    assert.deepEqual(sent.at(-1), ["download", "downloading", 0.25]);
    itemListeners.get("done")(null, "completed");
    assert.deepEqual(sent.at(-1), ["download", "completed"]);

    windowListeners.get("hide")();
    assert.deepEqual(sent.at(-1), ["window-event", "hide"]);
    app.isQuiting = false;
    const closeEvent = { preventDefault: operation("preventDefault") };
    windowListeners.get("close")(closeEvent);
    assert.deepEqual(calls.slice(-3), [["preventDefault"], ["blur"], ["hide"]]);
    assert.deepEqual(sent.at(-1), ["window-event", "close"]);
    windowListeners.get("session-end")(closeEvent);
    assert.deepEqual(sent.at(-1), ["app-exit"]);
    app.isQuiting = true;
    const quitting = calls.length;
    windowListeners.get("close")(closeEvent);
    assert.equal(
        calls.slice(quitting).some(([name]) => name === "exit" || name === "preventDefault"),
        false,
        "app.quit must reach will-quit cleanup rather than app.exit or close-to-tray"
    );

    const settingsEvent = { sender: mainWindow.webContents, senderFrame: mainWindow.webContents.mainFrame };
    const settingsHandler = handlers.get("cfw-repository");
    assert.equal(
        (
            await settingsHandler(settingsEvent, "settings-save", {
                home: settingsHome,
                settings: { proxyCore: "clash", randomMixedPort: false }
            })
        ).ok,
        true
    );
    const loaded = await settingsHandler(settingsEvent, "settings-load", { home: settingsHome });
    assert.equal(loaded.value.settings.proxyCore, "clash");
    assert.equal(loaded.value.settings.randomMixedPort, false);
    for (const [event, method] of [
        [{ ...settingsEvent, sender: {} }, "settings-save"],
        [{ ...settingsEvent, senderFrame: {} }, "settings-save"],
        [settingsEvent, "profiles-load"]
    ])
        assert.equal((await settingsHandler(event, method, { home: settingsHome, settings: {} })).ok, false);
    assert.equal(
        (await settingsHandler(settingsEvent, "settings-load", { home: settingsHome })).value.settings.proxyCore,
        "clash"
    );

    // Inspect actual registered adapters, then exercise lifecycle output rather
    // than matching source spellings in the composition entry.
    assert.equal(ipcListeners.has("cleanup-done"), true);
    assert.equal(sessionListeners.has("will-download"), true);
    for (const eventName of ["hide", "show", "maximize", "unmaximize", "enter-full-screen", "leave-full-screen"]) {
        assert.equal(typeof windowListeners.get(eventName), "function");
        windowListeners.get(eventName)();
        assert.deepEqual(sent.at(-1), ["window-event", eventName]);
    }
    assert.throws(
        () => registerApplicationCapabilities({ ipcMain, app, getMainWindow: () => mainWindow }),
        /duplicate IPC handler: app/
    );
    console.log("core IPC smoke: PASS");

    function operation(name) {
        return function (...args) {
            calls.push([name, ...args]);
            return `${name}-result`;
        };
    }

    function invoke(channel, operationName, ...args) {
        return handlers.get(channel)(
            { sender: mainWindow.webContents, senderFrame: mainWindow.webContents.mainFrame },
            operationName,
            ...args
        );
    }
}

main()
    .finally(() => fs.rmSync(isolatedRoot, { recursive: true, force: true }))
    .catch((error) => {
        console.error(error);
        process.exitCode = 1;
    });
