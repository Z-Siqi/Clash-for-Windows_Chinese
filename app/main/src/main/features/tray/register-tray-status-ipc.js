// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");

/** @param {{ipcMain:import("../../core/native/authorized-ipc").MainIpcTransport,trayIconController:Pick<import("./tray-icon-controller").TrayIconController,"update">}} dependencies */
function registerTrayStatusIpc({ ipcMain, trayIconController }) {
    ipcMain.on(IPC_CHANNELS.STATUS_CHANGED, function (_event, image) {
        if (typeof image === "string") trayIconController.update(image);
    });
}

module.exports = { registerTrayStatusIpc };
