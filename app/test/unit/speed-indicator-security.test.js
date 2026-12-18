"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { registerSpeedIndicator } = require("../../main/src/main/features/tray/register-speed-indicator");

test("speed indicator window uses an isolated channel-specific preload", async () => {
    let listener;
    let createdWindow;
    class BrowserWindow {
        constructor(options) {
            this.options = options;
            this.webContents = { send() {} };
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
    registerSpeedIndicator({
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

    const preload = fs.readFileSync(path.join(__dirname, "../../main/src/preload/speed-indicator.js"), "utf8");
    const callbacks = new Map();
    const sent = [];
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
                    }
                }
            };
        },
        document: {
            body,
            addEventListener(event, callback) {
                assert.equal(event, "DOMContentLoaded");
                callback();
            },
            getElementById(id) {
                if (id === "img") return image;
                assert.equal(id, "click-target");
                return {
                    addEventListener(event, callback) {
                        assert.equal(event, "click");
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
    click();
    assert.deepEqual(sent, [["enhanced-tray-click"]]);
    assert.deepEqual(Object.keys(context).sort(), ["HTMLImageElement", "document", "require"]);
});
