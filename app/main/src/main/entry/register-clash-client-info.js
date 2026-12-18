// @ts-check
"use strict";
const { IPC_CHANNELS } = require("../../shared/core/ipc/contracts");
const { ControllerClientPublication } = require("../core/network/controller-client-publication");

/** @param {import('../core/network/controller-client-publication').ControllerPublicationDependencies & {ipcMain:Pick<import('../core/native/authorized-ipc').MainIpcTransport,'on'>}} dependencies */
function registerClashClientInfo(dependencies) {
    const publication = new ControllerClientPublication(dependencies);
    dependencies.ipcMain.on(IPC_CHANNELS.CLASH_CORE_INFO, (event, info) => publication.publish(event, info));
    return publication;
}
module.exports = { registerClashClientInfo };
