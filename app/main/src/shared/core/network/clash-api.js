// @ts-check
"use strict";

/** @typedef {{status:number,data:Record<string,unknown>}} ClashResponse */
/** @typedef {Pick<import("axios").AxiosInstance,"get"|"post"|"put"|"patch"|"delete">} ControllerClient */
/** @typedef {{getClient:()=>ControllerClient|null}} ClashApiDependencies */
/** @typedef {import("axios").AxiosRequestConfig} RequestOptions */
class ClashApi {
    /** @param {ClashApiDependencies} dependencies */
    constructor({ getClient }) {
        this.getClient = getClient;
    }
    /** @param {"get"|"post"|"put"|"patch"|"delete"} method @param {string} url @param {unknown[]} args @returns {Promise<ClashResponse>} */
    request(method, url, ...args) {
        const client = this.getClient();
        if (!client) return Promise.reject(new Error("Clash Core is not ready"));
        return /** @type {Promise<ClashResponse>} */ (Reflect.apply(client[method], client, [url, ...args]));
    }
    isReady() {
        return Boolean(this.getClient());
    }
    /** @param {RequestOptions} [options] */
    getConfig(options) {
        return this.request("get", "/configs", options);
    }
    /** @param {Record<string,unknown>} config @param {RequestOptions} [options] */
    patchConfig(config, options) {
        return this.request("patch", "/configs", config, options);
    }
    /** @param {Record<string,unknown>} config @param {RequestOptions} [options] */
    putConfig(config, options) {
        return this.request("put", "/configs", config, options);
    }
    /** @param {RequestOptions} [options] */
    getProxies(options) {
        return this.request("get", "/proxies", options);
    }
    /** @param {RequestOptions} [options] */
    getProxyProviders(options) {
        return this.request("get", "/providers/proxies", options);
    }
    /** @param {RequestOptions} [options] */
    getRuleProviders(options) {
        return this.request("get", "/providers/rules", options);
    }
    /** @param {RequestOptions} [options] */
    getRules(options) {
        return this.request("get", "/rules", options);
    }
    /** @param {RequestOptions} [options] */
    getConnections(options) {
        return this.request("get", "/connections", options);
    }
    /** @param {RequestOptions} [options] */
    getVersion(options) {
        return this.request("get", "/version", options);
    }
    /** @param {string} groupName @param {string} proxyName */
    selectProxy(groupName, proxyName) {
        return this.request("put", `/proxies/${encodeURIComponent(groupName)}`, { name: proxyName });
    }
    closeConnections() {
        return this.request("delete", "/connections");
    }
    /** @param {string} id @param {RequestOptions} [options] */
    closeConnection(id, options) {
        return this.request("delete", `/connections/${encodeURIComponent(id)}`, options);
    }
    /** @param {string} name @param {RequestOptions} [options] */
    updateProxyProvider(name, options) {
        return this.request("put", `/providers/proxies/${encodeURIComponent(name)}`, {}, options);
    }
    /** @param {string} name @param {RequestOptions} [options] */
    updateRuleProvider(name, options) {
        return this.request("put", `/providers/rules/${encodeURIComponent(name)}`, {}, options);
    }
    /** @param {string} name @param {RequestOptions} [options] */
    healthCheckProxyProvider(name, options) {
        return this.request("get", `/providers/proxies/${encodeURIComponent(name)}/healthcheck`, options);
    }
    /** @param {string} type @param {string} name @param {RequestOptions} [options] */
    getProvider(type, name, options) {
        return this.request("get", `/providers/${type}/${encodeURIComponent(name)}`, options);
    }
    /** @param {string} name @param {RequestOptions} [options] @param {{name:string}} [provider] */
    testProxyDelay(name, options, provider) {
        if (provider) {
            return this.request(
                "get",
                `/providers/proxies/${encodeURIComponent(provider.name)}/${encodeURIComponent(name)}/healthcheck`,
                options
            );
        }
        return this.request("get", `/proxies/${encodeURIComponent(name)}/delay`, options);
    }
    /** @param {string} provider @param {string} name @param {RequestOptions} [options] */
    testProviderProxyDelay(provider, name, options) {
        return this.request(
            "get",
            `/providers/proxies/${encodeURIComponent(provider)}/${encodeURIComponent(name)}/healthcheck`,
            options
        );
    }
    /** @param {string} name @param {string} [type] */
    queryDns(name, type) {
        return this.request("get", "/dns/query", { params: { name, type } });
    }
    /** @param {RequestOptions} [options] */
    flushFakeIpCache(options) {
        return this.request("post", "/cache/fakeip/flush", {}, options);
    }
    /** @param {unknown} payload @param {RequestOptions} [options] */
    runScript(payload, options) {
        return this.request("post", "/script", payload, options);
    }
}

/** @param {ClashApiDependencies} dependencies */
function createClashApi(dependencies) {
    return new ClashApi(dependencies);
}

module.exports = { ClashApi, createClashApi };
