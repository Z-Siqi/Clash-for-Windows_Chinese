// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { sendToRenderer } = require("../../core/native/ipc-sender");

/**
 * @param {{ipcMain:import("../../core/native/authorized-ipc").MainIpcTransport,
 * getMainWindow:()=>{webContents:import("../../core/native/ipc-sender").RendererTarget & {mainFrame:unknown,isDestroyed:()=>boolean}}|null|undefined,
 * lifecycle:import("./clash-core-lifecycle").ClashCoreLifecycle}} dependencies
 */
function registerCoreLifecycleIpc({ ipcMain, getMainWindow, lifecycle }) {
    /** @param {unknown} sender @param {unknown} frame */
    function isDashboardFrame(sender, frame) {
        const owner = getMainWindow()?.webContents;
        return owner && sender === owner && frame === owner.mainFrame;
    }

    ipcMain.handle(IPC_CHANNELS.CORE_LIFECYCLE, (event, operation, request = {}) => {
        const { sender, senderFrame } = event;
        if (!isDashboardFrame(sender, senderFrame)) {
            throw new Error("Core lifecycle request did not originate from the dashboard main frame");
        }
        if (!request || typeof request !== "object" || Array.isArray(request))
            throw new Error("Invalid core lifecycle request");
        if (operation === "status") return lifecycle.getStatus();
        if (operation === "service-state") return lifecycle.getServiceState();
        if (operation === "stop") return lifecycle.stop(/** @type {{lightweightMode?:boolean}} */ (request));
        if (operation !== "start") throw new Error("Unsupported core lifecycle operation");
        const requestId = "requestId" in request ? request.requestId : undefined;
        if (
            requestId !== undefined &&
            (typeof requestId !== "number" || !Number.isSafeInteger(requestId) || requestId < 1)
        ) {
            throw new Error("Invalid core lifecycle request identity");
        }
        return lifecycle.start(
            /** @type {import("./clash-core-lifecycle").CoreStartRequest} */ (request),
            (type, value) => {
                // Navigation between the frame check and send can close the IPC
                // endpoint. Delivery failure must not change native ownership.
                try {
                    const owner = getMainWindow()?.webContents;
                    if (owner && !owner.isDestroyed() && isDashboardFrame(sender, senderFrame)) {
                        sendToRenderer(owner, IPC_CHANNELS.CORE_LIFECYCLE_EVENT, { requestId, type, value });
                    }
                } catch (_closed) {
                    /* The requesting renderer may close before this progress notification. */
                }
            }
        );
    });
}

module.exports = { registerCoreLifecycleIpc };
