// @ts-check
"use strict";

/** @typedef {import("./connection-view-types").ConnectionSnapshot} ConnectionView */
/** @typedef {{id:number,error?:string,view?:ConnectionView,batch:string[]}} WorkerReply */
/** @typedef {Pick<Worker,"onmessage"|"onerror"|"postMessage"|"terminate">} ConnectionWorker */
/** @typedef {{message:Record<string,unknown>,resolve?:(reply:WorkerReply)=>void,reject?:(error:Error)=>void}} Job */
/** @typedef {{worker:ConnectionWorker,onView:(view:ConnectionView)=>void,onError?:()=>void}} PipelineDependencies */

class ConnectionPipeline {
    #worker;
    #onView;
    #onError;
    #sequence = 0;
    /** @type {Job|undefined} */
    #active;
    /** @type {Job|undefined} */
    #pending;
    #stopped = false;
    #revision = 0;
    #latestQuery = {};
    /** @type {string|undefined} */
    #queryKey;
    /** @type {Job[]} */
    #commands = [];

    /** @param {PipelineDependencies} dependencies */
    constructor({
        worker,
        onView,
        onError = () => {
            /* Failure reporting is optional. */
        }
    }) {
        this.#worker = worker;
        this.#onView = onView;
        this.#onError = onError;
        worker.onmessage = ({ data }) => this.#receive(/** @type {WorkerReply} */ (data));
        worker.onerror = () => {
            if (this.#stopped) return;
            this.#onError();
            this.dispose();
        };
    }
    #pump() {
        if (this.#stopped || this.#active) return;
        const job = this.#commands.shift() || this.#pending;
        if (!job) return;
        if (job === this.#pending) this.#pending = undefined;
        this.#active = job;
        this.#worker.postMessage({ ...job.message, id: ++this.#sequence });
    }
    /** @param {WorkerReply} data */
    #receive(data) {
        if (this.#stopped || !this.#active || data.id !== this.#sequence) return;
        const job = this.#active;
        this.#active = undefined;
        if (data.error) {
            job.reject?.(new Error(data.error));
            this.#onError();
        } else {
            // A slow sort must not move the viewport back after newer scrolling.
            if (data.view && data.view.revision === this.#revision) this.#onView(Object.freeze(data.view));
            job.resolve?.(data);
        }
        this.#pump();
    }
    /** @param {object} query @param {unknown} [payload] @param {number} [sampledAt] */
    update(query, payload, sampledAt) {
        if (this.#stopped) return;
        const key = JSON.stringify(query);
        if (key !== this.#queryKey) {
            this.#queryKey = key;
            this.#revision++;
        }
        this.#latestQuery = { ...query, revision: this.#revision };
        const message = { ...this.#pending?.message, query: this.#latestQuery };
        if (payload !== undefined) Object.assign(message, { payload, sampledAt });
        // Only the newest full snapshot waits behind the in-flight job.
        this.#pending = { message };
        this.#pump();
    }
    /** @param {string} operation @param {object} [query] @returns {Promise<WorkerReply>} */
    command(operation, query = this.#latestQuery) {
        if (this.#stopped) return Promise.reject(new Error("Connections worker stopped"));
        return new Promise((resolve, reject) => {
            this.#commands.push({ message: { operation, query }, resolve, reject });
            this.#pump();
        });
    }
    dispose() {
        if (this.#stopped) return;
        this.#stopped = true;
        this.#worker.terminate();
        this.#active?.reject?.(new Error("Connections worker stopped"));
        for (const job of this.#commands) job.reject?.(new Error("Connections worker stopped"));
        this.#commands.length = 0;
        this.#active = this.#pending = undefined;
    }
}

/** @param {PipelineDependencies} dependencies */
function createConnectionPipeline(dependencies) {
    return new ConnectionPipeline(dependencies);
}

module.exports = { ConnectionPipeline, createConnectionPipeline };
