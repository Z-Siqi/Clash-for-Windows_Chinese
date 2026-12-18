// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");

/**
 * @param {{ipcMain:import("../../core/native/authorized-ipc").MainIpcTransport,
 * Notification:typeof import("electron").Notification,nativeImage:typeof import("electron").nativeImage,
 * shell:Pick<import("electron").Shell,"openPath"|"openExternal">,path:Pick<typeof import("node:path"),"join">,
 * staticRoot:string,platform?:NodeJS.Platform}} dependencies
 */
function registerNotificationIpc({
    ipcMain,
    Notification,
    nativeImage,
    shell,
    path,
    staticRoot,
    platform = process.platform
}) {
    ipcMain.on(IPC_CHANNELS.SHOW_NOTIFICATION, function (_event, options) {
        if (!options || typeof options !== "object" || Array.isArray(options)) return;
        const input = /** @type {import("electron").NotificationConstructorOptions & {folder?:string,url?:string}} */ (
            options
        );
        const iconPath = path.join(staticRoot, "imgs/logo_64.png");
        const notification = new Notification({
            ...input,
            icon: platform !== "darwin" ? nativeImage.createFromPath(iconPath) : undefined
        });

        if (input.folder) {
            notification.on("click", function () {
                if (input.folder) void shell.openPath(input.folder);
            });
        }
        if (input.url) {
            notification.on("click", function () {
                if (input.url) void shell.openExternal(input.url);
            });
        }
        notification.show();
    });
}

module.exports = { registerNotificationIpc };
