// @ts-check
"use strict";

const {
    IPC_CHANNELS,
    IPC_DEFINITIONS,
    assertChannel,
    assertIpcMessage
} = require("../../../shared/core/ipc/contracts");

/** @typedef {{mainFrame: unknown}} WebContentsIdentity */
/** @typedef {{sender: WebContentsIdentity, senderFrame: unknown, returnValue?: unknown}} MainIpcEvent */
/** @typedef {(event: MainIpcEvent, ...args: unknown[]) => unknown} MainIpcHandler */
/** @typedef {{handle(channel: string, handler: MainIpcHandler): unknown, on(channel: string, handler: MainIpcHandler): unknown}} MainIpcTransport */
/** @typedef {{ipcMain: MainIpcTransport, getMainWindow: () => {webContents: WebContentsIdentity} | null | undefined, getIndicatorWindow?: () => {webContents: WebContentsIdentity} | null | undefined}} AuthorizedIpcDependencies */

/** Validates every renderer request against its publishing main frame and contract. */
class AuthorizedIpcMain {
    /** @param {AuthorizedIpcDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
        this.handle = this.handle.bind(this);
        this.on = this.on.bind(this);
    }
    /** @param {MainIpcEvent} event @param {import("../../../shared/core/ipc/contracts").IpcChannel} channel @param {unknown[]} args */
    #authorized(event, channel, args) {
        const owner = this.dependencies.getMainWindow()?.webContents;
        if (owner && event?.sender === owner && event.senderFrame === owner.mainFrame) return true;
        const indicator = this.dependencies.getIndicatorWindow?.()?.webContents;
        return (
            channel === IPC_CHANNELS.WINDOW_CONTROL &&
            args.length === 1 &&
            args[0] === "show" &&
            !!indicator &&
            event?.sender === indicator &&
            event.senderFrame === indicator.mainFrame
        );
    }
    /** @param {import("../../../shared/core/ipc/contracts").IpcChannel} channel @param {MainIpcHandler} handler */
    handle(channel, handler) {
        assertChannel(channel);
        if (IPC_DEFINITIONS[channel].request?.method !== "invoke" && !IPC_DEFINITIONS[channel].invoke)
            throw Error("IPC channel is not an invoke request");
        this.dependencies.ipcMain.handle(channel, (event, ...args) => {
            if (!this.#authorized(event, channel, args)) throw Error("Unauthorized application IPC sender");
            assertIpcMessage(channel, "invoke", args);
            return handler(event, ...args);
        });
    }
    /** @param {import("../../../shared/core/ipc/contracts").IpcChannel} channel @param {MainIpcHandler} handler */
    on(channel, handler) {
        assertChannel(channel);
        if (IPC_DEFINITIONS[channel].request?.method !== "send") throw Error("IPC channel is not a send request");
        this.dependencies.ipcMain.on(channel, (event, ...args) => {
            if (!this.#authorized(event, channel, args)) return;
            try {
                assertIpcMessage(channel, "send", args);
            } catch (_invalid) {
                return; /* Malformed notifications cannot invoke native effects. */
            }
            return handler(event, ...args);
        });
    }
}
/** @param {AuthorizedIpcDependencies} dependencies */
function createAuthorizedIpcMain(dependencies) {
    return new AuthorizedIpcMain(dependencies);
}
module.exports = { createAuthorizedIpcMain, AuthorizedIpcMain };
