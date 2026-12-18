"use strict";

function installPinRequestAudit(ipcMain) {
    const handle = ipcMain.handle.bind(ipcMain);
    const requests = [];
    ipcMain.handle = function registerAuditedHandler(channel, listener) {
        if (channel !== "window") return handle(channel, listener);
        return handle(channel, async (event, operation, ...args) => {
            // Delegate to the real handler: the fixture observes requests and
            // confirmed results without making a native pin succeed artificially.
            const result = await listener(event, operation, ...args);
            if (operation === "setAlwaysOnTop") requests.push({ target: args[0], reported: result });
            if (operation === "getPinState") return { ...result, smokePinRequests: requests.slice() };
            return result;
        });
    };
}

module.exports = { installPinRequestAudit };
