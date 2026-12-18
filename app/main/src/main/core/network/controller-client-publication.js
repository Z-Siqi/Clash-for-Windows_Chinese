// @ts-check
"use strict";
/**
 * @typedef {object} ControllerPublicationDependencies
 * @property {Pick<import('./clash-client-registry').ClashClientRegistry,'update'>} registry
 * @property {()=>{webContents:import('../native/authorized-ipc').WebContentsIdentity}|null|undefined} getMainWindow
 */

/** Admits loopback controller credentials only from the current dashboard main frame. */
class ControllerClientPublication {
    /** @param {ControllerPublicationDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
    }
    /** @param {import('../native/authorized-ipc').MainIpcEvent} event @param {unknown} input */
    publish(event, input) {
        const owner = this.dependencies.getMainWindow()?.webContents;
        if (!owner || event.sender !== owner || event.senderFrame !== owner.mainFrame) return;
        if (!input || typeof input !== "object" || Array.isArray(input)) return;
        const info = /** @type {Record<string,unknown>} */ (input),
            port = info.port;
        if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65535) return;
        if (info.secret !== undefined && typeof info.secret !== "string") return;
        this.dependencies.registry.update({ port, ...(typeof info.secret === "string" && { secret: info.secret }) });
    }
}
module.exports = { ControllerClientPublication };
