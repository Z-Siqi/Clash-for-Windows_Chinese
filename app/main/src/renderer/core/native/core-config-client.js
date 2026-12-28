// @ts-check
"use strict";
const { RequestIds } = require("./request-ids");
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { bindClientMethods, unwrapResponse, responseRecord } = require("./client-support");
/** @typedef {{ipcRenderer:Pick<import("../../../shared/core/ipc/contracts").RendererIpc,"invoke"|"on"|"removeListener">,shouldReplaceWintun:()=>boolean|Promise<boolean>}} CoreConfigDependencies */
/** @typedef {Record<string,unknown>} CoreConfiguration */
class CoreConfigClient {
    #deps;
    #ids = new RequestIds();
    /** @param {CoreConfigDependencies} dependencies */
    constructor(dependencies) {
        this.#deps = dependencies;
        bindClientMethods(this, [
            "load",
            "metadata",
            "reset",
            "update",
            "updateGeoip",
            "startPac",
            "initialize",
            "randomizePorts"
        ]);
    }
    /** @template Result @param {string} operation @param {Record<string,unknown>} request @returns {Promise<Result>} */
    async #call(operation, request) {
        return /** @type {Result} */ (
            unwrapResponse(
                await this.#deps.ipcRenderer.invoke(IPC_CHANNELS.CORE_CONFIG, operation, request),
                "Core configuration operation failed"
            )
        );
    }
    /** @param {string} home @returns {Promise<CoreConfiguration>} */
    load(home) {
        return this.#call("load", { home });
    }
    /** @param {string} home @returns {Promise<{geoipModifiedAt:number}>} */
    metadata(home) {
        return this.#call("metadata", { home });
    }
    /** @param {string} home @returns {Promise<void>} */
    reset(home) {
        return this.#call("reset", { home });
    }
    /** @param {string} home @param {"allow-lan"|"ipv6"|"mixed-port"|"log-level"|"secret"|"bind-address"} key @param {unknown} value @param {number|"missing"} [expectedMixedPort] @returns {Promise<void>} */
    update(home, key, value, expectedMixedPort) {
        return this.#call("update-value", {
            home,
            key,
            value,
            ...(expectedMixedPort === undefined ? {} : { expectedMixedPort })
        });
    }
    /** @param {string} home @param {{url?:string,token?:string}} source @param {(percent:number)=>void} onProgress */
    async updateGeoip(home, { url, token }, onProgress) {
        const id = this.#ids.next();
        /** @type {import("../../../shared/core/ipc/contracts").IpcListener} */ const progress = (_event, value) => {
            const message = responseRecord(value);
            if (message.id === id && typeof message.percent === "number") onProgress(message.percent);
        };
        this.#deps.ipcRenderer.on(IPC_CHANNELS.GEOIP_PROGRESS, progress);
        try {
            return await this.#call("update-geoip", { home, id, url, token });
        } finally {
            this.#deps.ipcRenderer.removeListener(IPC_CHANNELS.GEOIP_PROGRESS, progress);
        }
    }
    /** @param {string} home @returns {Promise<{port:number}>} */
    startPac(home) {
        return this.#call("start-pac", { home });
    }
    /** @param {string} home @returns {Promise<void>} */
    async initialize(home) {
        return this.#call("initialize", { home, replaceWintun: await this.#deps.shouldReplaceWintun() });
    }
    /** @param {{clashPath:string,devMode:boolean,lightweightMode:boolean,onChange:(configuration:CoreConfiguration)=>void}} options */
    async randomizePorts({ clashPath, devMode, lightweightMode, onChange }) {
        const value = await /** @type {Promise<CoreConfiguration>} */ (
            this.#call("randomize-ports", { home: clashPath, devMode, lightweightMode })
        );
        onChange(value);
    }
}
/** @param {CoreConfigDependencies} dependencies */
function createCoreConfigClient(dependencies) {
    return Object.freeze(new CoreConfigClient(dependencies));
}
module.exports = { CoreConfigClient, createCoreConfigClient };
