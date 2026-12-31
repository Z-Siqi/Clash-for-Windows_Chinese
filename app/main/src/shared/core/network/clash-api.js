// @ts-check
"use strict";
const { isRuleIdentity } = require("./clash-api-contract");
const { ProfileLanPolicy } = require("./profile-lan-policy");

/** @typedef {{status:number,data:Record<string,unknown>}} ClashResponse */
/** @typedef {Pick<import("axios").AxiosInstance,"get"|"post"|"put"|"patch"|"delete">} ControllerClient */
/** @typedef {{getClient:()=>ControllerClient|null}} ClashApiDependencies */
/** @typedef {import("axios").AxiosRequestConfig} RequestOptions */
class ClashApi {
    #lan = new ProfileLanPolicy();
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
    async putConfig({ lan, ...config }, options) {
        const client = this.getClient();
        if (!client) throw Error("Clash Core is not ready");
        const response = await client.put("/configs", config, options);
        if (response.status === 204) {
            try {
                await this.#lan.reconcile(client, lan, () => this.getClient() === client);
            } catch {
                // The profile was accepted. A lost PATCH must not replay that PUT.
                return { status: 204, data: { lanUnconfirmed: true } };
            }
        }
        return { status: response.status, data: response.data };
    }
    /** @param {RequestOptions} [options] */
    getProxies(options) {
        return this.request("get", "/proxies", options);
    }
    /** @param {RequestOptions} [options] */
    getGroups(options) {
        return this.request("get", "/group", options);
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
    // Mihomo accepts an index alone and can return 204 for a missing rule.
    // Recheck its identity inside the host's serialized configuration queue.
    /** @param {import("./clash-api-contract").RuleIdentity} rule @param {boolean} disabled @param {RequestOptions} [options] */
    async setRuleDisabled(rule, disabled, options) {
        if (!isRuleIdentity(rule) || typeof disabled !== "boolean") throw new TypeError("Invalid live rule");
        const { status, data } = await this.getRules(options);
        const current = Array.isArray(data?.rules) ? data.rules[rule.index] : null;
        if (
            status !== 200 ||
            !isRuleIdentity(current) ||
            current.index !== rule.index ||
            current.type !== rule.type ||
            current.payload !== rule.payload ||
            current.proxy !== rule.proxy ||
            typeof (/** @type {{extra?:{disabled?:unknown}}} */ (current).extra?.disabled) !== "boolean"
        )
            return { status: 409, data: {} };
        return this.request("patch", "/rules/disable", { [rule.index]: disabled }, options);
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
    /** @param {string} groupName @param {RequestOptions} [options] */
    unpinProxy(groupName, options) {
        return this.request("delete", `/proxies/${encodeURIComponent(groupName)}`, options);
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
    /** @param {string} name @param {RequestOptions} options */
    async testGroupDelay(name, options) {
        if (!name || name === "." || name === "..") throw new TypeError("Invalid group");
        const path = "/group/" + encodeURIComponent(name);
        const client = this.getClient();
        if (!client) throw Error("Clash Core is not ready");
        // Mihomo clears the forced selection of automatic groups on this route.
        // Recheck the live type in the host configuration queue before issuing it.
        const group = await client.get(path, { ...options, params: undefined });
        if (
            group.status !== 200 ||
            group.data?.type !== "Selector" ||
            group.data.name !== name ||
            client !== this.getClient()
        )
            return { status: 409, data: {} };
        const response = await client.get(path + "/delay", options);
        return { status: response.status, data: /** @type {Record<string,unknown>} */ (response.data) };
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
    /** @param {RequestOptions} [options] */
    flushDnsCache(options) {
        return this.request("post", "/cache/dns/flush", {}, options);
    }
    /** @param {RequestOptions} [options] */
    updateGeoDatabases(options) {
        return this.request("post", "/configs/geo", {}, options);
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
