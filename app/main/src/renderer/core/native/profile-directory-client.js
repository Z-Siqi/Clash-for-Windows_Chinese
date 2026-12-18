// @ts-check
"use strict";
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { bindClientMethods, unwrapResponse } = require("./client-support");
/** @typedef {{ipcRenderer:Pick<import("../../../shared/core/ipc/contracts").RendererIpc,"invoke">,getHome:()=>string,activity:ReturnType<typeof import("../../../shared/core/native/operation-activity").createOperationActivity>}} ProfileDirectoryDependencies */
/** @typedef {{unchanged:true,token?:never}|{unchanged?:false,token:string}} DirectoryPreparation */
class ProfileDirectoryClient {
    #deps;
    /** @type {Map<string,()=>void>} */
    #preparations = new Map();
    /** @param {ProfileDirectoryDependencies} dependencies */
    constructor(dependencies) {
        this.#deps = dependencies;
        bindClientMethods(this, ["isBusy", "prepare", "commit", "cancel"]);
    }
    /** @template Result @param {string} operation @param {Record<string,unknown>} data @returns {Promise<Result>} */
    async #request(operation, data) {
        return /** @type {Result} */ (
            unwrapResponse(
                await this.#deps.ipcRenderer.invoke(IPC_CHANNELS.PROFILE_DIRECTORY, operation, {
                    home: this.#deps.getHome(),
                    ...data
                }),
                "Profile directory change failed"
            )
        );
    }
    isBusy() {
        return this.#deps.activity.isBusy();
    }
    /** @param {string} directory @param {boolean} [reset] @returns {Promise<DirectoryPreparation>} */
    async prepare(directory, reset = false) {
        const release = this.#deps.activity.freeze();
        try {
            const value = await /** @type {Promise<DirectoryPreparation>} */ (
                this.#request("prepare", { directory, reset })
            );
            if (value.unchanged) release();
            else this.#preparations.set(value.token, release);
            return value;
        } catch (error) {
            release();
            throw error;
        }
    }
    /** @param {string} token @returns {Promise<{restarting:true}>} */
    commit(token) {
        return this.#request("commit", { token });
    }
    /** @param {string} token */
    async cancel(token) {
        try {
            return await this.#request("cancel", { token });
        } finally {
            this.#preparations.get(token)?.();
            this.#preparations.delete(token);
        }
    }
}
/** @param {ProfileDirectoryDependencies} dependencies */
function createProfileDirectoryClient(dependencies) {
    return new ProfileDirectoryClient(dependencies);
}
module.exports = { ProfileDirectoryClient, createProfileDirectoryClient };
