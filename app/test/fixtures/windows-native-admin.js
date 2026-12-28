"use strict";

const path = require("node:path");
const { registerNativeAdminIpc } = require("../../main/src/main/entry/register-native-admin-ipc");

function nativeHarness(runtime, overrides = {}) {
    const webContents = { mainFrame: {} },
        handlers = {};
    let quits = 0;
    let handle;
    const { requiresDesktop, cleanupBlockedExit } = registerNativeAdminIpc({
        ipcMain: {
            handle(_channel, callback) {
                handle = callback;
            }
        },
        app: {
            isPackaged: true,
            quit: () => {
                quits++;
            },
            once: (event, callback) => {
                handlers[event] = callback;
            },
            getPath: (name) => (name === "home" ? "C:\\user" : "C:\\app\\app.exe")
        },
        getMainWindow: () => ({ webContents }),
        fs: {},
        path: path.win32,
        platform: "win32",
        arch: "x64",
        resourcesPath: "C:\\app\\resources",
        sudoPrompt: { exec() {} },
        createTapRuntime: runtime && (() => runtime),
        ...overrides
    });
    const event = { sender: webContents, senderFrame: webContents.mainFrame };
    return {
        handlers,
        requiresDesktop,
        cleanupBlockedExit,
        setSystemProxy: (enabled) =>
            handle(event, "system-proxy", "set", {
                filesPath: "C:\\app\\resources\\static\\files",
                clashPath: "C:\\user\\.config\\clash",
                mixedPort: 7890,
                innerServerPort: 7891,
                enabled
            }),
        get quits() {
            return quits;
        },
        networkStatus: () =>
            handle(event, "profile-network", "has-tap", {
                filesPath: "C:\\app\\resources\\static\\files",
                clashPath: "C:\\user\\.config\\clash"
            }),
        call: (action, extra = {}) =>
            handle(event, "tun", action, {
                filesPath: "C:\\app\\resources\\static\\files",
                clashPath: "C:\\user\\.config\\clash",
                ...extra
            })
    };
}

module.exports = { nativeHarness };
