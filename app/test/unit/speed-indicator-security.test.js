"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { registerSpeedIndicator } = require("../../main/src/main/features/tray/register-speed-indicator");
const { createAuthorizedIpcMain } = require("../../main/src/main/core/native/authorized-ipc");
const { registerWindowControlIpc } = require("../../main/src/main/features/window/register-window-control-ipc");
const { createShowMainWindow } = require("../../main/src/main/features/window/show-main-window");

test("speed indicator window uses an isolated channel-specific preload", async () => {
    let listener;
    let createdWindow;
    class BrowserWindow {
        constructor(options) {
            this.options = options;
            this.webContents = { mainFrame: {}, send() {} };
            createdWindow = this;
        }
        loadFile(file) {
            this.file = file;
        }
        show() {}
        setBounds() {}
        destroy() {}
    }

    const preloadPath = "C:\\electron\\entry\\preload\\speed-indicator.js";
    const indicator = registerSpeedIndicator({
        ipcMain: {
            on(_channel, callback) {
                listener = callback;
            }
        },
        BrowserWindow,
        nativeImage: {
            createFromDataURL() {
                return {
                    crop() {
                        return {
                            getSize: () => ({ width: 88, height: 69 }),
                            toDataURL: () => "data:image/png;base64,safe"
                        };
                    }
                };
            }
        },
        app: { getPath: () => "C:\\temp" },
        path,
        staticRoot: path.resolve(__dirname, "../../main/static"),
        preloadPath,
        getTray: () => ({}),
        platform: "win32"
    });

    await listener({}, "data:image/png;base64,input", 80, "#fff");
    assert.equal(createdWindow.options.webPreferences.nodeIntegration, false);
    assert.equal(createdWindow.options.webPreferences.contextIsolation, true);
    assert.equal(createdWindow.options.webPreferences.sandbox, true);
    assert.equal(createdWindow.options.webPreferences.preload, preloadPath);
    assert.equal(createdWindow.file, path.resolve(__dirname, "../../main/static/indicator.html"));
    const writtenHtml = fs.readFileSync(createdWindow.file, "utf8");
    assert.doesNotMatch(writtenHtml, /\brequire\s*\(|\bprocess\b/);
    assert.doesNotMatch(writtenHtml, /<script|onclick=/);
    assert.match(writtenHtml, /Content-Security-Policy/);
    assert.match(writtenHtml, /id="click-target"/);
    assert.match(writtenHtml, /-webkit-app-region:\s*drag/);
    assert.match(writtenHtml, /left:\s*50%;\s*-webkit-app-region:\s*no-drag/);

    const preload = fs.readFileSync(path.join(__dirname, "../../main/src/preload/speed-indicator.js"), "utf8");
    const callbacks = new Map();
    const sent = [];
    const handlers = new Map(),
        listeners = new Map(),
        effects = [];
    let minimized = false,
        visible = false;
    const main = {
        webContents: { mainFrame: {} },
        isVisible: () => visible,
        isFocused: () => visible,
        isMinimized: () => minimized,
        show: () => effects.push("show"),
        restore: () => effects.push("restore")
    };
    const getMainWindow = () => main;
    const ipcMain = createAuthorizedIpcMain({
        ipcMain: { handle: (name, fn) => handlers.set(name, fn), on: (name, fn) => listeners.set(name, fn) },
        getMainWindow,
        getIndicatorWindow: () => indicator.getWindow()
    });
    ipcMain.on("enhanced-tray-click", () => effects.push("tray"));
    registerWindowControlIpc({
        ipcMain,
        app: { quit: () => effects.push("quit") },
        getMainWindow,
        showMainWindow: createShowMainWindow({ getMainWindow, platform: "win32" })
    });
    const sender = createdWindow.webContents;
    const event = { sender, senderFrame: sender.mainFrame };
    class HTMLImageElement {}
    const image = new HTMLImageElement();
    const body = { style: {} };
    let click;
    const context = {
        HTMLImageElement,
        require(name) {
            assert.equal(name, "electron", "sandbox preload may load only Electron");
            return {
                ipcRenderer: {
                    on(channel, callback) {
                        callbacks.set(channel, callback);
                    },
                    send(...args) {
                        sent.push(args);
                        listeners.get(args[0])(event, ...args.slice(1));
                    },
                    async invoke(...args) {
                        sent.push(args);
                        return handlers.get(args[0])(event, ...args.slice(1));
                    }
                }
            };
        },
        document: {
            body,
            addEventListener(event, callback, options) {
                assert.equal(event, "DOMContentLoaded");
                assert.equal(options.once, true);
                callback();
            },
            getElementById(id) {
                if (id === "img") return image;
                assert.equal(id, "click-target");
                return {
                    addEventListener(event, callback) {
                        assert.equal(event, "click");
                        assert.equal(click, undefined);
                        click = callback;
                    }
                };
            }
        }
    };
    vm.runInNewContext(preload, context, { timeout: 1000 });
    assert.deepEqual([...callbacks.keys()], ["speed-update-win"]);
    const update = callbacks.get("speed-update-win");
    update({}, "data:image/png;base64,safe", "#fff");
    assert.equal(image.src, "data:image/png;base64,safe");
    assert.equal(body.style.backgroundColor, "#fff");
    for (const invalid of [[], [42], ["unsafe", {}], ["unsafe", "red", "extra"]]) update({}, ...invalid);
    assert.equal(image.src, "data:image/png;base64,safe");
    update({}, "data:image/png;base64,next");
    assert.equal(body.style.backgroundColor, "");
    await click();
    assert.deepEqual(effects, ["show"]);
    assert.deepEqual(sent, [["window-control", "show"]]);
    minimized = true;
    await click();
    visible = true;
    minimized = false;
    await click();
    assert.deepEqual(effects, ["show", "restore", "show"]);
    const control = handlers.get("window-control");
    for (const args of [[], ["hide"], ["show-or-hide"], ["show", "extra"]])
        assert.throws(() => control(event, ...args), /Unauthorized/);
    for (const invalid of [
        { sender, senderFrame: {} },
        { sender: { mainFrame: sender.mainFrame }, senderFrame: sender.mainFrame }
    ])
        assert.throws(() => control(invalid, "show"), /Unauthorized/);
    await indicator.dispose();
    assert.throws(() => control(event, "show"), /Unauthorized/);
    await click();
    assert.equal(sent.length, 4);
    assert.deepEqual(effects, ["show", "restore", "show"]);
    const owner = { sender: main.webContents, senderFrame: main.webContents.mainFrame };
    control(owner, "show-or-hide");
    listeners.get("enhanced-tray-click")(owner);
    assert.deepEqual(effects, ["show", "restore", "show", "quit", "tray"]);
    assert.deepEqual(Object.keys(context).sort(), ["HTMLImageElement", "document", "require"]);
});
