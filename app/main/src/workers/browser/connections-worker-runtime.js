// @ts-check
"use strict";

/** @typedef {{ingest: (payload: unknown, sampledAt?: number) => void, beginClose: (query: object) => void, closeBatch: () => string[], view: (query: object) => unknown}} WorkerConnectionModel */

/** Owns the request boundary; the model owns connection indexing and selection. */
class ConnectionsWorkerRuntime {
    /** @param {{model: WorkerConnectionModel, postMessage: (response: object) => void}} dependencies */
    constructor({ model, postMessage }) {
        this.model = model;
        this.postMessage = postMessage;
    }

    /** @param {{origin: string, data: unknown}} event */
    receive({ origin, data }) {
        // Dedicated-worker messages have an empty origin. Never accept a
        // Window-style message from another origin into this worker's state.
        if (origin !== "" || !data || typeof data !== "object") return;
        if (!("id" in data) || typeof data.id !== "number" || !Number.isSafeInteger(data.id) || data.id < 1) return;
        const query = "query" in data && data.query && typeof data.query === "object" ? data.query : {};
        try {
            if ("operation" in data && data.operation === "beginClose") this.model.beginClose(query);
            if ("operation" in data && data.operation === "closeBatch") {
                this.postMessage({ id: data.id, batch: this.model.closeBatch() });
                return;
            }
            if ("payload" in data && data.payload !== undefined) {
                const sampledAt =
                    "sampledAt" in data && typeof data.sampledAt === "number" ? data.sampledAt : undefined;
                this.model.ingest(data.payload, sampledAt);
            }
            this.postMessage({ id: data.id, view: this.model.view(query) });
        } catch (_error) {
            // Connection metadata and controller payloads must not enter diagnostics.
            this.postMessage({ id: data.id, error: "Could not process connections" });
        }
    }
}

module.exports = { ConnectionsWorkerRuntime };
