// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
/** @typedef {import('../../core/native/authorized-ipc').MainIpcEvent} MainIpcEvent */
/**
 * @typedef {{getMainWindow:()=>{webContents:{mainFrame:unknown}}|null|undefined,getLogFile:()=>string|undefined|Promise<string>,
 * readLastLines:{read:(file:string,count:number)=>Promise<string>},path:Pick<typeof import("node:path"),"dirname">,
 * shell:{openPath:(file:string)=>unknown,showItemInFolder:(file:string)=>unknown}}} CoreLogDependencies
 */

/** Reads and reveals only the lifecycle owner's current log, with bounded output. */
class CoreLogService {
    #dependencies;
    /** @param {CoreLogDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }
    /** @param {MainIpcEvent} event */
    #authorize(event) {
        const owner = this.#dependencies.getMainWindow()?.webContents;
        if (!owner || event.sender !== owner || event.senderFrame !== owner.mainFrame)
            throw Error("Invalid core log sender");
    }
    /** @param {MainIpcEvent} event @param {unknown} folder */
    async open(event, folder = false) {
        this.#authorize(event);
        if (typeof folder !== "boolean") throw Error("Invalid core log request");
        const { getLogFile, path, shell } = this.#dependencies,
            file = await getLogFile();
        if (!file) return;
        return folder ? shell.openPath(path.dirname(file)) : shell.showItemInFolder(file);
    }
    /** @param {MainIpcEvent} event @param {unknown} lineCount */
    async read(event, lineCount = 1000) {
        this.#authorize(event);
        if (typeof lineCount !== "number" || !Number.isInteger(lineCount) || lineCount < 0 || lineCount > 100000)
            throw Error("Invalid core log line count");
        const file = await this.#dependencies.getLogFile();
        if (!file || lineCount === 0) return "";
        try {
            return (await this.#dependencies.readLastLines.read(file, lineCount)).slice(-1048576);
        } catch (_error) {
            throw Error("Core log read failed");
        }
    }
}
/** @param {CoreLogDependencies & {ipcMain:Pick<import('../../core/native/authorized-ipc').MainIpcTransport,"handle">}} dependencies */
function registerCoreLogIpc(dependencies) {
    const service = new CoreLogService(dependencies);
    dependencies.ipcMain.handle(IPC_CHANNELS.CORE_LOG_OPEN, (event, folder) => service.open(event, folder));
    dependencies.ipcMain.handle(IPC_CHANNELS.CORE_LOG_READ, (event, lineCount) => service.read(event, lineCount));
    return service;
}
module.exports = { CoreLogService, registerCoreLogIpc };
