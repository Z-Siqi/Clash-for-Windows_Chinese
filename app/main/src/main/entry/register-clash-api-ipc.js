// @ts-check
"use strict";
const { IPC_CHANNELS } = require("../../shared/core/ipc/contracts");
const { ControllerApiGateway } = require("../features/clash-core/controller-api-gateway");
/** @param {import('../features/clash-core/controller-api-gateway').ControllerGatewayDependencies & {ipcMain:import('../core/native/authorized-ipc').MainIpcTransport}} dependencies */
function registerClashApiIpc(dependencies) {
    const gateway = new ControllerApiGateway(dependencies);
    dependencies.ipcMain.on(IPC_CHANNELS.CLASH_API_CANCEL, (event, id) => gateway.cancel(event, id));
    dependencies.ipcMain.handle(IPC_CHANNELS.CLASH_API, (event, operation, request) =>
        gateway.execute(event, operation, request)
    );
    return gateway;
}
module.exports = { registerClashApiIpc };
