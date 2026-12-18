// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { sendToRenderer } = require("../../core/native/ipc-sender");

const NAVIGATION_ITEMS = [
    ["General", "general"],
    ["Proxies", "proxy"],
    ["Profiles", "server"],
    ["Logs", "log"],
    ["连接", "connection"],
    ["Settings", "setting"],
    ["Feedback", "about"]
];

/** @param {{mainWindow:Pick<import("electron").BrowserWindow,"setTouchBar"|"webContents">,TouchBar:typeof import("electron").TouchBar,TouchBarButton:typeof import("electron").TouchBar.TouchBarButton}} dependencies */
function installTouchBar({ mainWindow, TouchBar, TouchBarButton }) {
    const items = NAVIGATION_ITEMS.map(
        ([label, route]) =>
            new TouchBarButton({
                label,
                backgroundColor: "#505050",
                click() {
                    sendToRenderer(mainWindow.webContents, IPC_CHANNELS.MENU_ITEM_CHANGE, route);
                }
            })
    );
    mainWindow.setTouchBar(new TouchBar({ items }));
}

module.exports = { installTouchBar };
