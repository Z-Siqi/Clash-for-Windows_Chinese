"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");

const root = path.resolve(__dirname, "../../..");
const preloadPath = path.join(root, "app/main/src/preload/dashboard.js");
const indexPath = path.join(root, "app/main/src/renderer/index.html");
const preloadLoaderPath = path.join(root, "app/main/src/main/entry/load-sandboxed-renderer.js");
const { createMainWindow } = require(path.join(root, "app/main/src/main/features/window/create-main-window"));
const { createShowMainWindow } = require(path.join(root, "app/main/src/main/features/window/show-main-window"));

async function main() {
    const calls = [];
    let createdWindow;
    class FakeBrowserWindow {
        constructor(options) {
            this.options = options;
            this.listeners = new Map();
            this.webContents = {
                listeners: new Map(),
                on: (event, listener) => this.webContents.listeners.set(event, listener),
                paste: () => calls.push(["paste"])
            };
            createdWindow = this;
        }
        setMenu(value) {
            calls.push(["set-menu", value]);
        }
        loadURL(url, options) {
            calls.push(["load-url", url, options]);
        }
    }
    let crashChoice = 0;
    let language = 0;
    const labels = createTranslator(() => language);
    const app = {
        getVersion: () => "1.2.3",
        quit: () => calls.push(["quit"])
    };
    createMainWindow({
        BrowserWindow: FakeBrowserWindow,
        nativeTheme: { shouldUseDarkColors: true },
        path,
        preloadPath: path.resolve("fixture/src/preload/dashboard.js"),
        staticRoot: "C:\\static",
        isLinux: () => true,
        app,
        dialog: {
            showMessageBox: async (_window, options) => {
                calls.push(["crash-dialog", options.message, options.buttons]);
                return { response: crashChoice };
            }
        },
        platform: "win32",
        url: "file:///index.html",
        getLanguage: () => labels,
        onRelaunch: () => calls.push(["relaunch"])
    });
    assert.equal(createdWindow.options.width, 850);
    assert.equal(createdWindow.options.backgroundColor, "#272531");
    assert.match(createdWindow.options.icon, /icon_512\.png$/);
    assert.match(createdWindow.options.webPreferences.preload, /dashboard\.js$/);
    assert.equal(createdWindow.options.webPreferences.nodeIntegration, false);
    assert.equal(createdWindow.options.webPreferences.nodeIntegrationInWorker, false);
    assert.equal(createdWindow.options.webPreferences.contextIsolation, true);
    assert.equal(createdWindow.options.webPreferences.sandbox, true);
    assert.equal(createdWindow.options.webPreferences.webSecurity, true);
    assert.deepEqual(calls.at(-1), ["load-url", "file:///index.html", { userAgent: "ClashforWindows/1.2.3" }]);
    let prevented = false;
    createdWindow.webContents.listeners.get("will-navigate")({
        preventDefault: () => {
            prevented = true;
        }
    });
    assert.equal(prevented, true);
    let pastePrevented = false;
    createdWindow.webContents.listeners.get("before-input-event")(
        {
            preventDefault: () => {
                pastePrevented = true;
            }
        },
        { type: "keyDown", key: "v", control: true, meta: false, alt: false, shift: false, isAutoRepeat: false }
    );
    assert.equal(pastePrevented, true);
    assert.deepEqual(calls.at(-1), ["paste"]);
    pastePrevented = false;
    createdWindow.webContents.listeners.get("before-input-event")(
        {
            preventDefault: () => {
                pastePrevented = true;
            }
        },
        { type: "keyDown", key: "v", control: true, meta: false, alt: false, shift: true, isAutoRepeat: false }
    );
    assert.equal(pastePrevented, false);
    await createdWindow.webContents.listeners.get("render-process-gone")(null, {
        reason: "crashed"
    });
    assert.deepEqual(calls.at(-1), ["relaunch"]);
    assert.deepEqual(calls.at(-2), ["crash-dialog", "仪表盘崩溃了！", ["重新加载", "退出"]]);
    crashChoice = 1;
    language = 1;
    await createdWindow.webContents.listeners.get("render-process-gone")(null, {
        reason: "crashed"
    });
    assert.deepEqual(calls.at(-1), ["quit"]);
    assert.deepEqual(calls.at(-2), ["crash-dialog", "Dashboard has crashed!", ["Reload", "Exit"]]);

    const showWindow = {
        isMinimized: () => true,
        restore: () => calls.push(["restore"]),
        show: () => calls.push(["show"]),
        setVisibleOnAllWorkspaces: (value) => calls.push(["all-workspaces", value])
    };
    createShowMainWindow({
        getMainWindow: () => showWindow,
        platform: "win32"
    })();
    assert.deepEqual(calls.at(-1), ["restore"]);
    createShowMainWindow({
        getMainWindow: () => showWindow,
        platform: "linux",
        setTimeoutFn: (callback) => callback()
    })();
    assert.deepEqual(calls.slice(-3), [["all-workspaces", true], ["show"], ["all-workspaces", false]]);

    verifyDelegation();
    console.log("window shell smoke: PASS");
}

function verifyDelegation() {
    assert.equal(fs.existsSync(preloadPath), true, "packaged preload entry is missing");
    assert.equal(fs.existsSync(preloadLoaderPath), true, "isolated renderer loader is missing");
    const html = fs.readFileSync(indexPath, "utf8");
    assert.doesNotMatch(html, /<script|\bprocess\b|\brequire\s*\(/, "page main world must not execute privileged code");
    assert.match(html, /Content-Security-Policy/);
    assert.match(html, /script-src 'self'/);
    assert.doesNotMatch(html, /unsafe-eval/, "page main-world CSP must not allow string evaluation");
    assert.match(html, /object-src 'none'/);
    assert.match(html, /base-uri 'none'/);
    const requested = [],
        worlds = [];
    const ipcRenderer = {};
    const context = {
        process: { sandboxed: true },
        require(name) {
            requested.push(name);
            assert.equal(name, "electron");
            return {
                ipcRenderer,
                webFrame: { setIsolatedWorldInfo: (world, info) => worlds.push({ world, info }) },
                contextBridge: {
                    exposeInMainWorld() {
                        assert.fail("The main page must not receive a preload bridge");
                    }
                }
            };
        }
    };
    vm.runInNewContext(fs.readFileSync(preloadPath, "utf8"), context, { filename: preloadPath });
    assert.deepEqual(requested, ["electron"]);
    assert.equal(worlds.length, 1);
    assert.equal(worlds[0].world, 999);
    assert.equal(worlds[0].info.securityOrigin, "cfw-preload://renderer");
    const directives = Object.fromEntries(
        worlds[0].info.csp
            .split(";")
            .map((value) => value.trim().split(/\s+/))
            .filter(([name]) => name)
            .map(([name, ...values]) => [name, values])
    );
    assert.deepEqual(directives["script-src"].sort(), ["'self'", "file:"].sort());
    assert.deepEqual(directives["object-src"], ["'none'"]);
    assert.deepEqual(directives["base-uri"], ["'none'"]);
    assert.equal(context.__CFW_HOST__.rendererSandboxed, true);
    assert.equal(context.__CFW_HOST__.electron.ipcRenderer, ipcRenderer);
    assert.equal(Object.isFrozen(context.__CFW_HOST__), true);
    assert.equal(Object.getOwnPropertyDescriptor(context, "__CFW_HOST__").writable, false);
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
