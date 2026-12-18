// @ts-check
"use strict";
const { IPC_CHANNELS } = require("../../core/ipc/contracts");

class AutoLaunch {
    /** @param {{ipcRenderer:Pick<import("../../core/ipc/contracts").RendererIpc,"invoke">}} dependencies */
    constructor({ ipcRenderer }) {
        this.ipcRenderer = ipcRenderer;
    }
    /** @param {boolean} enabled */
    set(enabled) {
        return this.ipcRenderer.invoke(IPC_CHANNELS.APP, "setLoginItemSettings", { openAtLogin: enabled });
    }
}
/** @param {ConstructorParameters<typeof AutoLaunch>[0]} dependencies */
function createAutoLaunch(dependencies) {
    const autoLaunch = new AutoLaunch(dependencies);
    return autoLaunch.set.bind(autoLaunch);
}
module.exports = { AutoLaunch, createAutoLaunch };
