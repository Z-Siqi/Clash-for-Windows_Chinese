"use strict";

const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");

function createFixturePolicy({
    electron,
    fs,
    path,
    yaml,
    temporaryRoot,
    applicationRoot,
    allowedWorkerMessages,
    getProfileUrl
}) {
    const normalize = (value) => (process.platform === "win32" ? value.toLowerCase() : value);
    const root = normalize(path.resolve(temporaryRoot));
    const windowPreloads = new WeakMap();
    let windowConstructor;
    function ownedBrowserWindow() {
        if (!windowConstructor)
            windowConstructor = new Proxy(electron.BrowserWindow, {
                construct(Target, args, NewTarget) {
                    const preload = args[0]?.webPreferences?.preload;
                    const allowed = ["dashboard.js", "speed-indicator.js"].map((name) =>
                        path.join(applicationRoot, "src/preload", name)
                    );
                    assert.ok(
                        typeof preload === "string" &&
                            allowed.some((file) => normalize(path.resolve(file)) === normalize(path.resolve(preload))),
                        "GUI fixture refused an unknown window preload"
                    );
                    const window = Reflect.construct(Target, args, NewTarget);
                    // Electron44 does not retain preload in getLastWebPreferences.
                    // Capture the exact owned input without altering native options.
                    windowPreloads.set(window, preload);
                    return window;
                }
            });
        return windowConstructor;
    }
    function temporaryPath(value) {
        assert.equal(typeof value, "string", "fixture paths must be strings");
        const resolved = path.resolve(value),
            normalized = normalize(resolved);
        assert.ok(
            normalized === root || normalized.startsWith(`${root}${path.sep}`),
            "GUI fixture refused a path outside its temporary root"
        );
        let ancestor = resolved;
        while (!fs.existsSync(ancestor)) ancestor = path.dirname(ancestor);
        const real = normalize(fs.realpathSync(ancestor));
        const actualRoot = normalize(fs.realpathSync(temporaryRoot));
        assert.ok(
            real === actualRoot || real.startsWith(`${actualRoot}${path.sep}`),
            "GUI fixture refused an escaping filesystem alias"
        );
    }
    const pathKeys = new Set([
        "home",
        "clashPath",
        "profilesPath",
        "directory",
        "profilePath",
        "trayScriptPath",
        "logPath",
        "logFilePath",
        "output"
    ]);
    function validatePaths(value) {
        if (!value || typeof value !== "object") return;
        for (const [key, child] of Object.entries(value)) {
            if (pathKeys.has(key) && typeof child === "string" && child) temporaryPath(child);
            else if (child && typeof child === "object") validatePaths(child);
        }
    }
    function installIpcPolicy() {
        const handle = electron.ipcMain.handle.bind(electron.ipcMain),
            on = electron.ipcMain.on.bind(electron.ipcMain);
        electron.ipcMain.handle = (channel, handler) =>
            handle(channel, (event, ...args) => {
                args.forEach(validatePaths);
                if (channel === "user-processes-start") return 0;
                if (channel === "public-content")
                    return {
                        status: 200,
                        data:
                            args[0] === "update"
                                ? { tag_name: electron.app.getVersion(), assets: [], body: "" }
                                : args[0] === "ads"
                                  ? { feedback: [] }
                                  : {}
                    };
                if (
                    channel === "start-download" ||
                    (channel === "core-config" && args[0] === "update-geoip") ||
                    (channel === "dhcp" && args[0] === "start")
                ) {
                    throw Error("Native network service/download is unavailable in the isolated GUI fixture");
                }
                const value = handler(event, ...args);
                if (channel === "app" && args[0] === "getRuntimeInfo") return { ...value, portableDataExists: false };
                return value;
            });
        electron.ipcMain.on = (channel, handler) =>
            on(channel, (event, ...args) => {
                try {
                    args.forEach(validatePaths);
                } catch (error) {
                    event.returnValue = { ok: false, error: error.message };
                    return;
                }
                return handler(event, ...args);
            });
    }
    const shortcuts = new Map(),
        blockers = new Set();
    const restricted = (object, label) =>
        new Proxy(object, {
            get(target, key) {
                if (Object.hasOwn(target, key)) return target[key];
                throw Error(`${label} capability is unavailable in the isolated GUI fixture: ${String(key)}`);
            }
        });
    const appMethods = [
        "on",
        "once",
        "removeListener",
        "removeAllListeners",
        "whenReady",
        "isReady",
        "getPath",
        "getAppPath",
        "getName",
        "getVersion",
        "getLocale",
        "getPreferredSystemLanguages",
        "setName",
        "setAboutPanelOptions",
        "setAppUserModelId",
        "setAsDefaultProtocolClient",
        "setLoginItemSettings",
        "requestSingleInstanceLock",
        "releaseSingleInstanceLock",
        "disableHardwareAcceleration",
        "quit",
        "exit",
        "relaunch"
    ];
    const app = Object.fromEntries(
        appMethods.map((key) => [
            key,
            typeof electron.app[key] === "function" ? electron.app[key].bind(electron.app) : undefined
        ])
    );
    app.listeners = (event) => {
        assert.equal(event, "will-quit", "GUI fixture permits only the will-quit listener query");
        return electron.app.listeners(event);
    };
    app.commandLine = restricted(
        {
            getSwitchValue(name) {
                assert.equal(name, "ozone-platform", "GUI fixture permits only the platform capability query");
                return electron.app.commandLine.getSwitchValue(name);
            }
        },
        "Command line"
    );
    Object.defineProperty(app, "name", { get: () => electron.app.name, enumerable: true });
    app.getPath = (name) => {
        assert.ok(
            ["home", "exe", "userData", "sessionData", "temp", "logs", "appData", "documents", "downloads"].includes(
                name
            ),
            "GUI fixture refused an unscoped application path"
        );
        return electron.app.getPath(name);
    };
    for (const key of ["isPackaged", "isQuiting", "dock"])
        Object.defineProperty(app, key, {
            get: () => electron.app[key],
            set: (value) => {
                electron.app[key] = value;
            },
            enumerable: true
        });
    const facade = (object, names, label) =>
        restricted(Object.fromEntries(names.map((key) => [key, (...args) => object[key](...args)])), label);
    class FixtureNotification extends EventEmitter {
        show() {}
        close() {}
        static isSupported() {
            return false;
        }
    }
    const originalFork = electron.utilityProcess.fork.bind(electron.utilityProcess);
    const utilityProcess = {
        fork(file, args, options) {
            const script = path.join(applicationRoot, "src/workers/utility/script-worker.js");
            const profile = path.join(applicationRoot, "src/workers/utility/profile-worker.js");
            assert.ok(file === script || file === profile, "GUI fixture refused an unknown utility worker");
            const worker = originalFork(file, args, options),
                post = worker.postMessage.bind(worker);
            worker.postMessage = (message) => {
                try {
                    validatePaths(message);
                    if (file === script)
                        assert.ok(
                            allowedWorkerMessages.has(message),
                            "GUI fixture refuses untrusted dynamic code; only its fixed script probe is permitted"
                        );
                    else {
                        assert.equal(message.type, "download");
                        assert.equal(
                            message.url,
                            getProfileUrl(),
                            "GUI fixture downloads only its loopback subscription"
                        );
                        const text = message.app?.settings?.profileParsersText;
                        const parsers = text ? yaml.parse(text)?.parsers : [];
                        assert.ok(
                            !parsers ||
                                (Array.isArray(parsers) &&
                                    parsers.every((parser) => !parser.code && !parser.file && !parser.remote)),
                            "GUI fixture refuses executable profile parsers"
                        );
                    }
                    const safeMessage =
                        file === profile
                            ? {
                                  ...message,
                                  app: {
                                      ...message.app,
                                      settings: { ...message.app.settings, updateProfileThroughClashProxy: false }
                                  }
                              }
                            : message;
                    post(safeMessage);
                } catch (error) {
                    worker.kill();
                    throw error;
                }
            };
            return worker;
        }
    };
    const safe = {
        app: restricted(app, "Application"),
        shell: facade(electron.shell, ["openPath", "openExternal", "showItemInFolder"], "Shell"),
        dialog: facade(
            electron.dialog,
            [
                "showMessageBox",
                "showMessageBoxSync",
                "showOpenDialog",
                "showOpenDialogSync",
                "showSaveDialog",
                "showCertificateTrustDialog"
            ],
            "Dialog"
        ),
        utilityProcess,
        Notification: FixtureNotification,
        globalShortcut: {
            register: (key, callback) => {
                shortcuts.set(key, callback);
                return true;
            },
            unregister: (key) => shortcuts.delete(key),
            unregisterAll: () => shortcuts.clear(),
            isRegistered: (key) => shortcuts.has(key)
        },
        powerSaveBlocker: {
            start: () => {
                const id = blockers.size + 1;
                blockers.add(id);
                return id;
            },
            stop: (id) => blockers.delete(id),
            isStarted: (id) => blockers.has(id)
        }
    };
    // Electron's screen and other UI modules initialize after app readiness.
    // The adapter must not force their lazy exports during fixture preflight.
    Object.defineProperty(safe, "BrowserWindow", { get: ownedBrowserWindow, enumerable: true });
    for (const key of [
        "ipcMain",
        "Menu",
        "nativeImage",
        "nativeTheme",
        "powerMonitor",
        "screen",
        "clipboard",
        "TouchBar",
        "Tray"
    ]) {
        Object.defineProperty(safe, key, { get: () => electron[key], enumerable: true });
    }
    const adapter = restricted(safe, "Electron");
    return {
        adapter,
        utilityProcess,
        installIpcPolicy,
        temporaryPath,
        validatePaths,
        getWindowPreload: (window) => windowPreloads.get(window)
    };
}

module.exports = { createFixturePolicy };
