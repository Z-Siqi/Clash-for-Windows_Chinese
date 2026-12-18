// @ts-check
"use strict";
const { bindClientMethods } = require("./client-support");
const SERVICE_STATUS = Object.freeze({
    Active: "Active",
    Inactive: "Inactive",
    NonExistent: "NonExistent",
    Unknown: "Unknown"
});
/** @typedef {typeof SERVICE_STATUS[keyof typeof SERVICE_STATUS]} ServiceStatus */
/** @typedef {{status:()=>Promise<ServiceStatus>,inspect:()=>Promise<Record<string,unknown>>,needUpdate:()=>Promise<boolean>,install:(method?:0|1)=>Promise<unknown>,uninstall:()=>Promise<unknown>,update:()=>Promise<unknown>}} ServiceOperations */
class ServiceModeClient {
    #service;
    status = SERVICE_STATUS;
    /** @param {{service: ServiceOperations}} dependencies */
    constructor({ service }) {
        this.#service = service;
        bindClientMethods(this, [
            "statusService",
            "inspect",
            "needUpdate",
            "installService",
            "uninstallService",
            "updateService"
        ]);
    }
    statusService() {
        return this.#service.status();
    }
    inspect() {
        return this.#service.inspect();
    }
    needUpdate() {
        return this.#service.needUpdate();
    }
    /** @param {0 | 1} [method] */
    installService(method) {
        return this.#service.install(method);
    }
    uninstallService() {
        return this.#service.uninstall();
    }
    updateService() {
        return this.#service.update();
    }
}
/** @param {{service: ServiceOperations}} dependencies */
function createServiceModeClient(dependencies) {
    return Object.freeze(new ServiceModeClient(dependencies));
}
module.exports = { SERVICE_STATUS, ServiceModeClient, createServiceModeClient };
