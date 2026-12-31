// @ts-check
"use strict";
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { profileSourceDigest } = require("../../../shared/core/storage/profile-source-digest");
const { bindClientMethods, unwrapResponse } = require("./client-support");
/** @typedef {{ipcRenderer: Pick<import("../../../shared/core/ipc/contracts").RendererIpc,"invoke">,getHome:()=>string}} ProviderFileDependencies */
/** @typedef {"proxy" | "rule"} ProviderKind */
class ProviderFileClient {
    #deps;
    /** @param {ProviderFileDependencies} dependencies */
    constructor(dependencies) {
        this.#deps = dependencies;
        bindClientMethods(this, ["read", "write", "open", "reveal", "findCache", "revealCache"]);
    }
    /** @template Result @param {string} operation @param {Record<string,unknown>} request @returns {Promise<Result>} */
    async #call(operation, request) {
        return /** @type {Result} */ (
            unwrapResponse(
                await this.#deps.ipcRenderer.invoke(IPC_CHANNELS.PROVIDER_FILE, operation, {
                    home: this.#deps.getHome(),
                    ...request
                }),
                "Provider file operation failed"
            )
        );
    }
    /** @param {ProviderKind} kind @param {string} name @returns {Promise<string>} */
    read(kind, name) {
        return this.#call("read", { kind, name });
    }
    /** @param {ProviderKind} kind @param {string} name @param {string} source @param {string} original @param {()=>boolean} [current] @returns {Promise<void>} */
    async write(kind, name, source, original, current) {
        const home = this.#deps.getHome();
        const expectedDigest = await profileSourceDigest(original);
        if (home !== this.#deps.getHome() || (current && !current())) throw Error("Provider changed");
        return this.#call("write", { kind, name, source, expectedDigest });
    }
    /** @param {ProviderKind} kind @param {string} name @returns {Promise<unknown>} */
    open(kind, name) {
        return this.#call("open", { kind, name });
    }
    /** @param {ProviderKind} kind @param {string} name @returns {Promise<void>} */
    reveal(kind, name) {
        return this.#call("reveal", { kind, name });
    }
    /** @param {string} hash @returns {Promise<ProviderKind | null>} */
    findCache(hash) {
        return this.#call("find-cache", { hash });
    }
    /** @param {string} hash @returns {Promise<ProviderKind | null>} */
    revealCache(hash) {
        return this.#call("reveal-cache", { hash });
    }
}
/** @param {ProviderFileDependencies} dependencies */
function createProviderFileClient(dependencies) {
    return new ProviderFileClient(dependencies);
}
module.exports = { ProviderFileClient, createProviderFileClient };
