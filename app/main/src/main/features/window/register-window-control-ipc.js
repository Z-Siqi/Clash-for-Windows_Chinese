// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
/** @typedef {{app:{quit:()=>unknown},getMainWindow:()=>{isVisible:()=>boolean,isFocused:()=>boolean}|null|undefined,showMainWindow:()=>void}} DashboardVisibilityDependencies */

/** Resolves the show/hide shortcut against current visibility and keyboard focus. */
class DashboardVisibility {
    /** @param {DashboardVisibilityDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
    }
    /** @param {unknown} operation */
    execute(operation) {
        const { app, getMainWindow, showMainWindow } = this.dependencies;
        if (operation === "show") return showMainWindow();
        if (operation === "show-or-hide") {
            const window = getMainWindow();
            if (window?.isVisible() && window.isFocused()) return app.quit();
            // Showing must not fall through to the close path (issue #292).
            return showMainWindow();
        }
        return app.quit();
    }
}
/** @param {DashboardVisibilityDependencies & {ipcMain:Pick<import('../../core/native/authorized-ipc').MainIpcTransport,'handle'>}} dependencies */
function registerWindowControlIpc(dependencies) {
    const visibility = new DashboardVisibility(dependencies);
    dependencies.ipcMain.handle(IPC_CHANNELS.WINDOW_CONTROL, (_event, operation) => visibility.execute(operation));
    return visibility;
}
module.exports = { registerWindowControlIpc, DashboardVisibility };
