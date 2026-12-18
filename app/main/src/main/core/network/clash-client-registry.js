// @ts-check
"use strict";

const { createAxiosClient } = require("../../../shared/core/network/clash-clients");
const { createNodeHttpAgents } = require("../../../shared/core/network/node-http-agents");

/** @typedef {{axios: Pick<import("axios").AxiosStatic, "create">, createAgents?: typeof createNodeHttpAgents}} RegistryDependencies */

class ClashClientRegistry {
    #axios;
    #createAgents;
    #closed = false;
    /** @type {import("../../../shared/core/network/node-http-agents").NodeHttpAgents | null} */
    #agents = null;
    /** @type {import("axios").AxiosInstance | null} */
    #client = null;
    /** @type {{controllerPort: number, secret: string} | null} */
    #connectionInfo = null;

    /** @param {RegistryDependencies} dependencies */
    constructor({ axios, createAgents = createNodeHttpAgents }) {
        this.#axios = axios;
        this.#createAgents = createAgents;
        this.getClient = this.getClient.bind(this);
        this.getConnectionInfo = this.getConnectionInfo.bind(this);
    }

    /** @param {{port?: number, secret?: string}} info */
    update(info = {}) {
        if (
            this.#closed ||
            typeof info.port !== "number" ||
            !Number.isInteger(info.port) ||
            info.port < 1 ||
            info.port > 65535
        )
            return;
        const secret = info.secret || "";
        if (this.#connectionInfo?.controllerPort === info.port && this.#connectionInfo.secret === secret) return;
        const agents = this.#createAgents();
        let client;
        try {
            client = createAxiosClient({ axios: this.#axios, controllerPort: info.port, secret, agents });
        } catch (error) {
            agents.dispose();
            throw error;
        }
        const previous = this.#agents;
        this.#agents = agents;
        this.#client = client;
        this.#connectionInfo = { controllerPort: info.port, secret };
        previous?.dispose();
    }

    getClient() {
        return this.#client;
    }
    getConnectionInfo() {
        return this.#connectionInfo && { ...this.#connectionInfo };
    }
    dispose() {
        if (this.#closed) return;
        this.#closed = true;
        this.#client = null;
        this.#connectionInfo = null;
        this.#agents?.dispose();
        this.#agents = null;
    }
}

/** @param {RegistryDependencies} dependencies */
function createClashClientRegistry(dependencies) {
    return new ClashClientRegistry(dependencies);
}

module.exports = { ClashClientRegistry, createClashClientRegistry };
