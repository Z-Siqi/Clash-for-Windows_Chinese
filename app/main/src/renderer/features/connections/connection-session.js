// @ts-check
"use strict";

/** @typedef {{on:(event:"message",callback:(payload:unknown)=>void)=>unknown,terminate:()=>void}} ConnectionClient */
/**
 * @typedef {{
 *     client: ConnectionClient | null;
 *     closingConnections: boolean;
 *     searchText: string;
 *     clashWSClient: (stream: string) => ConnectionClient | null;
 *     updateView: (payload?: unknown) => void;
 *     viewQuery: () => object;
 *     clashApi: {
 *         closeConnection: (id: string) => Promise<unknown>;
 *         closeConnections: () => Promise<unknown>;
 *     };
 * }} ConnectionView
 */
/** @typedef {{command:(operation:string,query?:object)=>Promise<{batch:string[]}>}} Pipeline */

class ConnectionSession {
    #view;
    #dependencies;
    /** @param {ConnectionView} view @param {{raw:(client:ConnectionClient)=>ConnectionClient,pipeline:()=>Pipeline|undefined}} dependencies */
    constructor(view, dependencies) {
        this.#view = view;
        this.#dependencies = dependencies;
    }
    close() {
        const client = this.#view.client;
        this.#view.client = null;
        client?.terminate();
    }
    open() {
        this.close();
        const client = this.#view.clashWSClient("connections");
        if (!client) return;
        client.on("message", (payload) => {
            if (this.#view.client === client) this.#view.updateView(payload);
        });
        this.#view.client = this.#dependencies.raw(client);
    }
    /** @param {string} id */
    closeConnection(id) {
        return this.#view.clashApi.closeConnection(id);
    }
    async closeAll() {
        const view = this.#view;
        if (view.closingConnections) return;
        view.closingConnections = true;
        try {
            if (!view.searchText) {
                await view.clashApi.closeConnections();
                return;
            }
            const pipeline = this.#dependencies.pipeline();
            if (!pipeline) return;
            await pipeline.command("beginClose", view.viewQuery());
            for (;;) {
                const { batch } = await pipeline.command("closeBatch");
                if (!batch.length) break;
                await Promise.allSettled(batch.map((id) => view.clashApi.closeConnection(id)));
            }
        } finally {
            view.closingConnections = false;
        }
    }
}

module.exports = { ConnectionSession };
