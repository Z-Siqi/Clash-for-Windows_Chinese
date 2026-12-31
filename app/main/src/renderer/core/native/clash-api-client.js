// @ts-check
"use strict";
const { RequestIds } = require("./request-ids");
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { CLASH_API_OPERATIONS } = require("../../../shared/core/network/clash-api-contract");
const { bindClientMethods, responseRecord } = require("./client-support");

/** @typedef {{timeout?:number,params?:Record<string,unknown>,signal?:AbortSignal,cancelToken?:{throwIfRequested:()=>void,promise:PromiseLike<unknown>},validateStatus?:(status:number)=>boolean}} ClashRequestOptions */
/** @template [Data=unknown] @typedef {{status:number,data:Data}} ClashResponse */
/** @typedef {{ipcRenderer:Pick<import("../../../shared/core/ipc/contracts").RendererIpc,"invoke"|"send">,isReady:()=>boolean,onRequestChange?:(delta:number)=>unknown}} ClashApiDependencies */
class ClashApiClient {
    #deps;
    #ids = new RequestIds();
    #closed = false;
    /** @type {Set<number>} */ #active = new Set();
    /** @param {ClashApiDependencies} dependencies */
    constructor({
        onRequestChange = () => {
            /* Loading indicators are optional for headless consumers. */
        },
        ...dependencies
    }) {
        this.#deps = { ...dependencies, onRequestChange };
        bindClientMethods(this, [
            "isReady",
            "dispose",
            .../** @type {(keyof typeof CLASH_API_OPERATIONS)[]} */ (Object.keys(CLASH_API_OPERATIONS))
        ]);
    }
    isReady() {
        return !this.#closed && this.#deps.isReady();
    }
    /** @param {number} id */
    #cancel(id) {
        if (this.#active.delete(id)) this.#deps.ipcRenderer.send(IPC_CHANNELS.CLASH_API_CANCEL, id);
    }
    /** @template [Data=unknown] @param {keyof typeof CLASH_API_OPERATIONS} operation @param {unknown[]} values @returns {Promise<ClashResponse<Data>>} */
    async #request(operation, values) {
        if (!this.isReady()) throw new Error("Clash Core is not ready");
        const [count, optionIndex] = CLASH_API_OPERATIONS[operation];
        const id = this.#ids.next();
        const options = /** @type {ClashRequestOptions} */ (optionIndex >= 0 ? values[optionIndex] || {} : {});
        const cancel = () => this.#cancel(id);
        options.cancelToken?.throwIfRequested();
        if (options.signal?.aborted)
            throw Object.assign(new Error("Controller request canceled"), { code: "ERR_CANCELED", __CANCEL__: true });
        this.#active.add(id);
        options.signal?.addEventListener("abort", cancel, { once: true });
        options.cancelToken?.promise.then(cancel);
        this.#deps.onRequestChange(1);
        try {
            /** @type {{id:number,args:unknown[],options:{timeout?:number,params?:Record<string,unknown>,acceptAllStatus:boolean},provider?:{name:string}}} */
            const request = {
                id,
                args: values.slice(0, count),
                options: {
                    timeout: options.timeout,
                    params: options.params,
                    acceptAllStatus: typeof options.validateStatus === "function"
                }
            };
            if (operation === "testProxyDelay" && values[2])
                request.provider = { name: /** @type {{name:string}} */ (values[2]).name };
            const result = responseRecord(
                await this.#deps.ipcRenderer.invoke(IPC_CHANNELS.CLASH_API, operation, request)
            );
            if (this.#closed)
                throw Object.assign(new Error("Controller request canceled"), {
                    code: "ERR_CANCELED",
                    __CANCEL__: true
                });
            if (!result.ok) {
                const detail = responseRecord(result.error);
                const error = Object.assign(
                    new Error(typeof detail.message === "string" ? detail.message : "Controller request failed"),
                    detail
                );
                if (error.code === "ERR_CANCELED") error.__CANCEL__ = true;
                throw error;
            }
            return /** @type {ClashResponse<Data>} */ (result.value);
        } finally {
            this.#active.delete(id);
            options.signal?.removeEventListener("abort", cancel);
            this.#deps.onRequestChange(-1);
        }
    }
    dispose() {
        this.#closed = true;
        for (const id of this.#active) this.#cancel(id);
    }
    /** @param {ClashRequestOptions} [options] @returns {Promise<ClashResponse<Record<string,unknown>>>} */
    getConfig(options) {
        return this.#request("getConfig", [options]);
    }
    /** @param {Record<string,unknown>} config @param {ClashRequestOptions} [options] @returns {Promise<ClashResponse<unknown>>} */
    patchConfig(config, options) {
        return this.#request("patchConfig", [config, options]);
    }
    /** @param {Record<string,unknown>} config @param {ClashRequestOptions} [options] @returns {Promise<ClashResponse<unknown>>} */
    putConfig(config, options) {
        return this.#request("putConfig", [config, options]);
    }
    /** @param {ClashRequestOptions} [options] @returns {Promise<ClashResponse<Record<string,unknown>>>} */
    getProxies(options) {
        return this.#request("getProxies", [options]);
    }
    /** @param {ClashRequestOptions} [options] @returns {Promise<ClashResponse<Record<string,unknown>>>} */
    getGroups(options) {
        return this.#request("getGroups", [options]);
    }
    /** @param {ClashRequestOptions} [options] @returns {Promise<ClashResponse<Record<string,unknown>>>} */
    getProxyProviders(options) {
        return this.#request("getProxyProviders", [options]);
    }
    /** @param {ClashRequestOptions} [options] @returns {Promise<ClashResponse<Record<string,unknown>>>} */
    getRuleProviders(options) {
        return this.#request("getRuleProviders", [options]);
    }
    /** @param {ClashRequestOptions} [options] @returns {Promise<ClashResponse<Record<string,unknown>>>} */
    getRules(options) {
        return this.#request("getRules", [options]);
    }
    /** @param {import("../../../shared/core/network/clash-api-contract").RuleIdentity} rule @param {boolean} disabled @param {ClashRequestOptions} [options] @returns {Promise<ClashResponse<unknown>>} */
    setRuleDisabled(rule, disabled, options) {
        const { index, type, payload, proxy } = rule;
        return this.#request("setRuleDisabled", [{ index, type, payload, proxy }, disabled, options]);
    }
    /** @param {ClashRequestOptions} [options] @returns {Promise<ClashResponse<Record<string,unknown>>>} */
    getConnections(options) {
        return this.#request("getConnections", [options]);
    }
    /** @param {ClashRequestOptions} [options] @returns {Promise<ClashResponse<Record<string,unknown>>>} */
    getVersion(options) {
        return this.#request("getVersion", [options]);
    }
    /** @param {string} groupName @param {string} proxyName @returns {Promise<ClashResponse<unknown>>} */
    selectProxy(groupName, proxyName) {
        return this.#request("selectProxy", [groupName, proxyName]);
    }
    /** @param {string} groupName @param {ClashRequestOptions} [options] @returns {Promise<ClashResponse<unknown>>} */
    unpinProxy(groupName, options) {
        return this.#request("unpinProxy", [groupName, options]);
    }
    /**  @returns {Promise<ClashResponse<unknown>>} */
    closeConnections() {
        return this.#request("closeConnections", []);
    }
    /** @param {string} id @param {ClashRequestOptions} [options] @returns {Promise<ClashResponse<unknown>>} */
    closeConnection(id, options) {
        return this.#request("closeConnection", [id, options]);
    }
    /** @param {string} name @param {ClashRequestOptions} [options] @returns {Promise<ClashResponse<unknown>>} */
    updateProxyProvider(name, options) {
        return this.#request("updateProxyProvider", [name, options]);
    }
    /** @param {string} name @param {ClashRequestOptions} [options] @returns {Promise<ClashResponse<unknown>>} */
    updateRuleProvider(name, options) {
        return this.#request("updateRuleProvider", [name, options]);
    }
    /** @param {string} name @param {ClashRequestOptions} [options] @returns {Promise<ClashResponse<unknown>>} */
    healthCheckProxyProvider(name, options) {
        return this.#request("healthCheckProxyProvider", [name, options]);
    }
    /** @param {"rules"|"proxies"} type @param {string} name @param {ClashRequestOptions} [options] @returns {Promise<ClashResponse<Record<string,unknown>>>} */
    getProvider(type, name, options) {
        return this.#request("getProvider", [type, name, options]);
    }
    /** @param {string} name @param {ClashRequestOptions} [options] @param {{name:string}} [provider] @returns {Promise<ClashResponse<Record<string,unknown>>>} */
    testProxyDelay(name, options, provider) {
        return this.#request("testProxyDelay", [name, options, provider]);
    }
    /** @param {string} name @param {ClashRequestOptions} options @returns {Promise<ClashResponse<Record<string,unknown>>>} */
    testGroupDelay(name, options) {
        return this.#request("testGroupDelay", [name, options]);
    }
    /** @param {string} provider @param {string} name @param {ClashRequestOptions} [options] @returns {Promise<ClashResponse<Record<string,unknown>>>} */
    testProviderProxyDelay(provider, name, options) {
        return this.#request("testProviderProxyDelay", [provider, name, options]);
    }
    /** @param {string} name @param {string} type @returns {Promise<ClashResponse<Record<string,unknown>>>} */
    queryDns(name, type) {
        return this.#request("queryDns", [name, type]);
    }
    /** @param {ClashRequestOptions} [options] @returns {Promise<ClashResponse<unknown>>} */
    flushFakeIpCache(options) {
        return this.#request("flushFakeIpCache", [options]);
    }
    /** @param {ClashRequestOptions} [options] @returns {Promise<ClashResponse<unknown>>} */
    flushDnsCache(options) {
        return this.#request("flushDnsCache", [options]);
    }
    /** @param {ClashRequestOptions} [options] @returns {Promise<ClashResponse<unknown>>} */
    updateGeoDatabases(options) {
        return this.#request("updateGeoDatabases", [options]);
    }
    /** @param {Record<string,unknown>} payload @param {ClashRequestOptions} [options] @returns {Promise<ClashResponse<unknown>>} */
    runScript(payload, options) {
        return this.#request("runScript", [payload, options]);
    }
}
/** @param {ClashApiDependencies} dependencies */
function createClashApiClient(dependencies) {
    return Object.freeze(new ClashApiClient(dependencies));
}
module.exports = { ClashApiClient, createClashApiClient };
