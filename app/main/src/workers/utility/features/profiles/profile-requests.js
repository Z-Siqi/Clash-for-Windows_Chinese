// @ts-check
"use strict";

const { config: releaseConfig } = require("../../../../shared/core/release/release-info");
const { createCertificateExceptionMatcher } = require("../../../../shared/core/network/certificate-exceptions");
const { createCertificateRequestOptions } = require("../../../../shared/core/network/certificate-request-options");
const { createNodeHttpAgents } = require("../../../../shared/core/network/node-http-agents");
const { resolveDownloadPolicy } = require("../../../../shared/core/network/profile-download-policy");

/** @typedef {import("./profile-parser-types").ParserDependencies} ParserDependencies */
class ProfileRequests {
    /** @param {ParserDependencies} deps */
    constructor(deps) {
        this.store = deps.store;
        this.axios = deps.axios;
        this.yaml = deps.yaml;
        this.HttpsProxyAgent = deps.HttpsProxyAgent;
    }
    /** @param {Record<string,string>} [extra] */
    configuredHeaders(extra = {}) {
        /** @type {Record<string,string>} */
        let custom = {};
        const text = this.store.state.app.settings.headersText;
        if (text)
            try {
                custom = this.yaml.parse(text).headers || {};
            } catch (_error) {
                /* Malformed optional headers use the fixed safe default headers below. */
            }
        // HTTP header names are case-insensitive; custom UAs must replace the default.
        /** @type {Record<string,string>} */
        const headers = { pragma: "no-cache", "user-agent": releaseConfig.subscriptionUserAgent };
        for (const values of [extra, custom]) {
            for (const [name, value] of Object.entries(values)) {
                headers[name.toLowerCase() === "user-agent" ? "user-agent" : name] = value;
            }
        }
        return headers;
    }
    /** @param {string} url @param {((options:import("node:https").AgentOptions)=>import("node:https").Agent)} [createAgent] */
    certificateOptions(url, createAgent) {
        return createCertificateRequestOptions({
            url,
            createAgent,
            allowsCertificate: createCertificateExceptionMatcher({
                yaml: this.yaml,
                text: this.store.state.app.settings.unsafeURLsText,
                originsText: this.store.state.app.settings.unsafeURLOriginsText
            })
        });
    }
    /** @param {string} url */
    downloadLimits(url) {
        const { timeout, maxContentLength } = resolveDownloadPolicy({
            settings: this.store.state.app.settings,
            yaml: this.yaml,
            url
        });
        // Axios counts decompressed bytes, including gzip subscriptions.
        return { timeout, maxContentLength };
    }
    /** @param {string} url @param {import("axios").AxiosRequestConfig} [options] @param {Record<string,string>} [headers] */
    async directRequest(url, options = {}, headers = {}) {
        const certificate = this.certificateOptions(url);
        const agents = createNodeHttpAgents({ httpsAgent: certificate.httpsAgent });
        try {
            return await this.axios.get(url, {
                validateStatus: () => true,
                ...options,
                ...certificate,
                httpAgent: agents.httpAgent,
                ...this.downloadLimits(url),
                headers: this.configuredHeaders(headers),
                responseType: "text",
                transformResponse: [/** @param {unknown} value */ (value) => value]
            });
        } finally {
            agents.dispose();
        }
    }
    /** @param {string} url @param {import("axios").AxiosRequestConfig} [options] @param {Record<string,string>} [headers] */
    async proxiedRequest(url, options = {}, headers = {}) {
        const { "mixed-port": mixedPort, authentication = [] } = this.store.state.app.confData;
        const proxy = `http://${authentication.length ? `${authentication[0]}@` : ""}127.0.0.1:${mixedPort}`;
        const certificate = this.certificateOptions(url, (options) => new this.HttpsProxyAgent({ proxy, ...options }));
        const agents = createNodeHttpAgents({ httpsAgent: certificate.httpsAgent });
        try {
            return await this.axios.get(url, {
                validateStatus: () => true,
                ...options,
                ...certificate,
                httpAgent: agents.httpAgent,
                ...this.downloadLimits(url),
                headers: this.configuredHeaders(headers),
                responseType: "text",
                transformResponse: [/** @param {unknown} value */ (value) => value],
                proxy: false
            });
        } finally {
            agents.dispose();
        }
    }
}
module.exports = { ProfileRequests };
