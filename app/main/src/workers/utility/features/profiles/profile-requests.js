// @ts-check
"use strict";

const { config: releaseConfig } = require("../../../../shared/core/release/release-info");
const { isMihomo } = require("../../../../shared/core/clash-core/core-capabilities");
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
    subscriptionHeaderOptions(extra = {}) {
        /** @type {Record<string, import("axios").AxiosHeaderValue | Record<string, unknown>>} */
        let custom = {};
        const { headersText: text, proxyCore } = this.store.state.app.settings;
        if (text)
            try {
                custom = this.yaml.parse(text).headers || {};
            } catch (_error) {
                /* Malformed optional headers use the fixed safe default headers below. */
            }
        /** @type {Record<string, import("axios").AxiosHeaderValue>} */
        const headers = {
            pragma: "no-cache",
            "user-agent": isMihomo(proxyCore)
                ? releaseConfig.subscriptionUserAgent
                : releaseConfig.legacySubscriptionUserAgent
        };
        // Any user-defined header can carry credentials. Keep only the built-in defaults public.
        /** @type {Set<string>} */
        const sensitiveHeaders = new Set();
        for (const values of [extra, custom]) {
            for (const [rawName, value] of Object.entries(values)) {
                // Axios flattens nested YAML maps such as "common" into untracked header names.
                if (value && typeof value === "object" && !Array.isArray(value)) continue;
                const name = rawName.trim();
                const key = name.toLowerCase();
                headers[key === "user-agent" ? key : name] = value;
                sensitiveHeaders.add(key);
            }
        }
        return { headers, sensitiveHeaders: [...sensitiveHeaders] };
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
                ...this.subscriptionHeaderOptions(headers),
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
                ...this.subscriptionHeaderOptions(headers),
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
