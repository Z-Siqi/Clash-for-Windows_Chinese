// @ts-check
"use strict";

/** @param {unknown} externalController */
function parseControllerPort(externalController) {
    if (!externalController) return 0;
    const value = String(externalController).trim();
    const match = value.match(/:(\d+)$/);
    return match ? Number.parseInt(match[1], 10) || 0 : 0;
}

/** @typedef {{axios?: Pick<import("axios").AxiosStatic, "create">, WebSocket?: typeof import("ws"), controllerPort: number, secret?: string, agents?: import("./node-http-agents").NodeHttpAgents}} ControllerTransportOptions */

/** Creates transports confined to the authenticated loopback controller. */
class ControllerTransport {
    #options;
    /** @param {ControllerTransportOptions} options */
    constructor(options) {
        this.#options = options;
    }
    createHttpClient() {
        const { axios, controllerPort, secret = "", agents } = this.#options;
        if (controllerPort <= 0 || !axios) return null;
        return axios.create({
            baseURL: `http://127.0.0.1:${controllerPort}/`,
            timeout: 5000,
            // Credentials must never follow environment proxies or redirects.
            proxy: false,
            maxRedirects: 0,
            ...(agents && { httpAgent: agents.httpAgent, httpsAgent: agents.httpsAgent }),
            headers: { Authorization: `Bearer ${secret}` }
        });
    }
    /** @param {string} endpoint @param {string[]} [query] */
    createSocket(endpoint, query = []) {
        const { WebSocket, controllerPort, secret = "" } = this.#options;
        if (controllerPort <= 0 || !WebSocket) return null;
        const normalizedEndpoint = endpoint.startsWith("/") ? endpoint : `/${endpoint}`;
        const querySuffix = query.length > 0 ? `&${query.join("&")}` : "";
        return new WebSocket(
            `ws://127.0.0.1:${controllerPort}${normalizedEndpoint}?token=${encodeURIComponent(secret)}${querySuffix}`
        );
    }
}
/** @param {ControllerTransportOptions} options */
function createAxiosClient(options) {
    return new ControllerTransport(options).createHttpClient();
}
/** @param {ControllerTransportOptions} options */
function createWebSocketFactory(options) {
    const transport = new ControllerTransport(options);
    return transport.createSocket.bind(transport);
}
module.exports = { ControllerTransport, parseControllerPort, createAxiosClient, createWebSocketFactory };
