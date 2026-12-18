// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { sendToRenderer } = require("../../core/native/ipc-sender");

const { createShortcutBindings } = require("./shortcut-bindings");

/**
 * @param {{ipcMain:import("../../core/native/authorized-ipc").MainIpcTransport,
 * globalShortcut:import("electron").GlobalShortcut,
 * getMainWindow:()=>{webContents:import("../../core/native/ipc-sender").RendererTarget}|null|undefined}} dependencies
 */
function registerGlobalShortcutIpc({ ipcMain, globalShortcut, getMainWindow }) {
    const bindings = createShortcutBindings({
        globalShortcut,
        onPressed: (action) => sendToRenderer(getMainWindow()?.webContents, IPC_CHANNELS.SHORTCUT_PRESSED, action)
    });
    ipcMain.handle(IPC_CHANNELS.GLOBAL_SHORTCUT, function (_event, operation, ...args) {
        const [first, second] = args;
        switch (operation) {
            case "bind":
                if (typeof first === "string" && typeof second === "string") return bindings.bind(first, second);
                break;
            case "capture":
                if (typeof first === "boolean") return bindings.capture(first);
                break;
            case "register":
                if (typeof first === "string")
                    return globalShortcut.register(first, function () {
                        sendToRenderer(getMainWindow()?.webContents, IPC_CHANNELS.SHORTCUT_PRESSED, first);
                    });
                break;
            case "unregister":
                if (typeof first === "string") return globalShortcut.unregister(first);
                break;
            case "isRegistered":
                if (typeof first === "string") return globalShortcut.isRegistered(first);
                break;
        }
        throw Error("Invalid global shortcut operation");
    });
}

module.exports = { registerGlobalShortcutIpc };
