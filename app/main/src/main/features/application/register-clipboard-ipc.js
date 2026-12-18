// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const MAX_CLIPBOARD_TEXT_LENGTH = 16 * 1024 * 1024;
/** @typedef {{clipboard:{readText:()=>string|Promise<string>,writeText:(value:string)=>unknown},getMainWindow:()=>{webContents:{mainFrame:unknown}}|null|undefined}} ClipboardDependencies */

/** Grants bounded clipboard access only to the current dashboard main frame. */
class DashboardClipboard {
    /** @param {ClipboardDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
    }
    /** @param {import('../../core/native/authorized-ipc').MainIpcEvent} event @param {unknown} operation @param {unknown} value */
    async execute(event, operation, value) {
        const owner = this.dependencies.getMainWindow()?.webContents;
        if (!owner || event.sender !== owner || event.senderFrame !== owner.mainFrame)
            throw Error("Clipboard request did not originate from the main window");
        if (operation === "readText") return this.dependencies.clipboard.readText();
        if (operation === "writeText" && typeof value === "string" && value.length <= MAX_CLIPBOARD_TEXT_LENGTH) {
            await this.dependencies.clipboard.writeText(value);
            return true;
        }
        throw Error("Unsupported clipboard operation");
    }
}
/** @param {ClipboardDependencies & {ipcMain:Pick<import('../../core/native/authorized-ipc').MainIpcTransport,'handle'>}} dependencies */
function registerClipboardIpc(dependencies) {
    const clipboard = new DashboardClipboard(dependencies);
    dependencies.ipcMain.handle(IPC_CHANNELS.CLIPBOARD, (event, operation, value) =>
        clipboard.execute(event, operation, value)
    );
    return clipboard;
}
module.exports = { MAX_CLIPBOARD_TEXT_LENGTH, registerClipboardIpc, DashboardClipboard };
