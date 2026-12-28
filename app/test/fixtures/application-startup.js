"use strict";

const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { EventEmitter } = require("node:events");
const root = path.resolve(__dirname, "../../..");
const mainPath = path.join(root, "app/main/src/main/entry/start-application.js");
const { registerAppLifecycle } = require("../../main/src/main/features/application/register-app-lifecycle");

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

/** Native effects are replaced before the entry is evaluated. */
function applicationStartup({ failWindow = false, lock = true } = {}) {
    const shell = deferred();
    const bounds = deferred();
    const calls = [];
    const windows = [];
    const handlers = new Map();
    const app = Object.assign(new EventEmitter(), {
        isReady: () => false,
        disableHardwareAcceleration: () => calls.push("disable-acceleration"),
        setAppUserModelId() {},
        setName() {},
        setAboutPanelOptions() {},
        setAsDefaultProtocolClient: () => calls.push("protocol"),
        requestSingleInstanceLock: () => lock,
        getPath: () => path.join(root, "unused-fixture-path"),
        getName: () => "Clash for Windows",
        quit() {
            calls.push("quit");
            this.emit("before-quit");
            this.emit("will-quit");
        }
    });
    const ipcMain = {
        on(channel, listener) {
            if (handlers.has(channel)) throw Error("Duplicate IPC registration");
            handlers.set(channel, listener);
        },
        handle(channel, listener) {
            if (handlers.has(channel)) throw Error("Duplicate IPC registration");
            handlers.set(channel, listener);
        }
    };
    const electron = {
        app,
        ipcMain,
        powerMonitor: new EventEmitter(),
        dialog: {},
        screen: { getAllDisplays: () => [] },
        TouchBar: { TouchBarButton: {} }
    };
    const register =
        (name) =>
        ({ ipcMain: transport }) => {
            calls.push(name);
            transport.handle(name, () => {});
        };
    const exportsByName = {
        registerAppLifecycle,
        DashboardWindowBounds: class {
            async load() {
                calls.push("bounds-load");
                await bounds.promise;
            }
            attach() {
                calls.push("bounds-attach");
            }
            async flush() {}
        },
        applicationDialogs: () => ({}),
        nativeDialogs: () => ({}),
        createAuthorizedIpcMain: () => ipcMain,
        createUnsafeUrlPolicy: () => ({ allowsCertificate: () => false }),
        resolveRuntimePaths: async () => ({ staticRoot: "/fixture/static", dashboardUrl: "file:///fixture" }),
        createTranslator: () => ({}),
        getSystemLanguage: () => "en",
        initialLanguageIndex: () => 1,
        createClashClientRegistry: () => ({ dispose() {}, getClient() {} }),
        createClashApi: () => ({}),
        createShowMainWindow: () => Object.assign(() => calls.push("show"), { dispose() {} }),
        createWindowBoundsNormalizer: () => () => ({}),
        createTrayIconController: () => ({ setTray() {} }),
        createNetworkChangeMonitor: () => ({}),
        registerWlanStatus: () => () => {},
        registerShutdownHandler: () => calls.push("shutdown-handler"),
        registerDownloadIpc: register("download"),
        registerApplicationCapabilities: register("capabilities"),
        registerWindowControlIpc: register("window-ipc"),
        registerTrayStatusIpc: register("tray-ipc"),
        registerNotificationIpc: register("notification"),
        registerPowerMonitor: () => calls.push("power"),
        registerMainWindowLifecycle: () => calls.push("window-lifecycle"),
        createTrayState: () => ({ language: 1 }),
        createContextMenuBuilder: () => () => {},
        createTrayLifecycle: () => ({
            create() {
                calls.push("tray");
            },
            getOpenMenu() {}
        }),
        buildStaticTrayMenu: () => ({}),
        createTrayProxyProgress: () => ({ dispose() {} }),
        registerTrayStateIpc: register("tray-state"),
        registerSpeedIndicator: () => {
            calls.push("speed");
            return {};
        },
        installApplicationMenu: () => calls.push("menu"),
        createMainWindow: () => {
            if (failWindow) throw Error("Fixture window creation failed");
            calls.push("window");
            let destroyed = false;
            const window = Object.assign(new EventEmitter(), {
                webContents: Object.assign(new EventEmitter(), { mainFrame: {}, send() {} }),
                isDestroyed: () => destroyed,
                isMinimized: () => false,
                close() {
                    destroyed = true;
                    this.emit("closed");
                }
            });
            windows.push(window);
            return window;
        }
    };
    const noEffect = () => {};
    const exportsByModule = new Proxy(exportsByName, {
        get(target, key) {
            return target[key] || noEffect;
        }
    });
    const load = (name) => {
        if (name === "electron") return electron;
        if (name === "../core/native/quit-cleanup") return require("../../main/src/main/core/native/quit-cleanup");
        if (name === "axios") return { default: {} };
        if (name === "../features/application/fix-shell-path") return () => shell.promise;
        if (name.startsWith(".")) return exportsByModule;
        // The entry receives inert filesystem and OS adapters.
        if (name === "fs") return {};
        if (name === "os")
            return {
                networkInterfaces() {
                    throw Error("Unexpected OS access");
                }
            };
        if (["path", "url"].includes(name)) return require(name);
        throw Error("Unexpected fixture import: " + name);
    };
    const module = { exports: {} };
    vm.runInNewContext(
        fs.readFileSync(mainPath, "utf8"),
        {
            require: load,
            module,
            process: { platform: "linux", arch: "x64", cwd: () => root },
            console: { error: (...args) => calls.push(["error", ...args]), warn() {} }
        },
        { filename: mainPath }
    );
    return {
        app,
        calls,
        windows,
        handlers,
        shell,
        bounds,
        start: () => module.exports.startApplication({ mainDirname: root })
    };
}

module.exports = { applicationStartup };
