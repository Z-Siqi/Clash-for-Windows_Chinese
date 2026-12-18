// @ts-check
"use strict";

const http = require("node:http");
const https = require("node:https");

/** Owns the sockets of one request chain, including redirects and body drain. */
class NodeHttpAgents {
    #closed = false;
    #http;
    #https;

    /** @param {{httpAgent: http.Agent, httpsAgent: https.Agent}} dependencies */
    constructor({ httpAgent, httpsAgent }) {
        this.#http = httpAgent;
        this.#https = httpsAgent;
    }
    get httpAgent() {
        return this.#http;
    }
    get httpsAgent() {
        return this.#https;
    }
    dispose() {
        if (this.#closed) return;
        this.#closed = true;
        try {
            this.#http.destroy();
        } finally {
            this.#https.destroy();
        }
    }
}

/** @param {{httpsAgent?: https.Agent}} [options] */
function createNodeHttpAgents({ httpsAgent } = {}) {
    return new NodeHttpAgents({
        // Node18's global Agent closes response connections. An owned pooled
        // socket remains open until the caller has consumed the complete body.
        httpAgent: new http.Agent({ keepAlive: true }),
        httpsAgent: httpsAgent || new https.Agent({ keepAlive: true, rejectUnauthorized: true })
    });
}

module.exports = { NodeHttpAgents, createNodeHttpAgents };
