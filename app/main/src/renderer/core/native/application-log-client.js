// @ts-check
"use strict";
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
/** @typedef {Pick<import("../../../shared/core/ipc/contracts").RendererIpc, "send">} RendererIpc */
class ApplicationLogClient {
    #ipc;
    /** @param {{ipcRenderer: RendererIpc}} dependencies */
    constructor({ ipcRenderer }) {
        this.#ipc = ipcRenderer;
        this.info = this.info.bind(this);
        this.warn = this.warn.bind(this);
        this.error = this.error.bind(this);
    }
    /** @param {"info" | "warn" | "error"} level @param {unknown[]} messages */
    #write(level, messages) {
        this.#ipc.send(
            IPC_CHANNELS.APPLICATION_LOG_WRITE,
            level,
            messages.map((message) => String(message).slice(0, 8192)).slice(0, 8)
        );
    }
    /** @param {...unknown} messages */
    info(...messages) {
        this.#write("info", messages);
    }
    /** @param {...unknown} messages */
    warn(...messages) {
        this.#write("warn", messages);
    }
    /** @param {...unknown} messages */
    error(...messages) {
        this.#write("error", messages);
    }
}
/** @param {{ipcRenderer: RendererIpc}} dependencies */
function createApplicationLogClient(dependencies) {
    return new ApplicationLogClient(dependencies);
}
module.exports = { ApplicationLogClient, createApplicationLogClient };
