// @ts-check
"use strict";
const { registerQuitCleanup } = require("../../core/native/quit-cleanup");
const { DashboardDocumentLifetime } = require("../../core/native/dashboard-document-lifetime");
const { CLASH_API_OPERATIONS, isRuleIdentity } = require("../../../shared/core/network/clash-api-contract");
/** @typedef {keyof typeof CLASH_API_OPERATIONS} ControllerOperation */
/** @typedef {{status:number,data?:unknown}} ControllerResponse */
/** @typedef {{mainFrame:unknown,isDestroyed?:()=>boolean,on?:(name:string,listener:(...args:unknown[])=>void)=>unknown,once?:(name:'destroyed',listener:()=>void)=>unknown}} ControllerOwner */
/** @typedef {{sender:ControllerOwner,senderFrame:unknown}} ControllerEvent */
/** @typedef {{operation:ControllerOperation,id:number,args:unknown[],abort:AbortController}} ControllerRequest */
/**
 * @typedef {object} ControllerGatewayDependencies
 * @property {()=>{webContents:ControllerOwner}|null|undefined} getMainWindow
 * @property {Partial<Pick<import("../../../shared/core/network/clash-api").ClashApi,ControllerOperation>>} clashApi
 * @property {(configuration:unknown)=>unknown} [onConfigApplied]
 * @property {{begin:()=>()=>void}} [activity]
 * @property {{once:(name:'will-quit',listener:()=>void)=>unknown}} [app]
 */

/** Admits semantic operations and reconstructs their transport options in main. */
class ControllerApiRequestPolicy {
    /** @param {unknown} operation @param {unknown} input @returns {ControllerRequest} */
    prepare(operation, input) {
        if (typeof operation !== "string" || !Object.hasOwn(CLASH_API_OPERATIONS, operation))
            throw Error("Unsupported controller operation");
        const name = /** @type {ControllerOperation} */ (operation);
        const request = this.#record(input);
        const id = request.id;
        if (typeof id !== "number" || !Number.isSafeInteger(id) || id <= 0)
            throw Error("Invalid controller request identity");
        const [count, optionIndex] = CLASH_API_OPERATIONS[name];
        if (!Array.isArray(request.args) || request.args.length !== count)
            throw Error("Invalid controller operation arguments");
        if (name === "getProvider" && !["rules", "proxies"].includes(request.args[0]))
            throw Error("Unsupported provider type");
        if (
            (name === "unpinProxy" || name === "testGroupDelay") &&
            (typeof request.args[0] !== "string" || !request.args[0] || [".", ".."].includes(request.args[0]))
        )
            throw Error("Invalid proxy group");
        if (name === "setRuleDisabled" && (!isRuleIdentity(request.args[0]) || typeof request.args[1] !== "boolean"))
            throw Error("Invalid live rule");
        const abort = new AbortController();
        /** @type {{signal:AbortSignal,timeout?:number,validateStatus?:()=>boolean,params?:unknown}} */
        const options = { signal: abort.signal };
        const requestedOptions = this.#record(request.options);
        if (requestedOptions.timeout !== undefined) {
            const timeout = requestedOptions.timeout;
            if (typeof timeout !== "number" || !Number.isSafeInteger(timeout) || timeout < 0 || timeout > 300000)
                throw Error("Invalid controller timeout");
            options.timeout = timeout;
        }
        if (requestedOptions.acceptAllStatus === true) options.validateStatus = () => true;
        if (requestedOptions.params) options.params = requestedOptions.params;
        // An accepted PUT can outlive its page. Bound that barrier even if its
        // caller requested an unlimited transport timeout.
        if (name === "putConfig" && !(options.timeout && options.timeout > 0)) options.timeout = 300000;
        if (name === "setRuleDisabled") options.timeout = Math.min(options.timeout || 10000, 10000);
        if (name === "testGroupDelay") {
            const { timeout, url } = this.#record(requestedOptions.params);
            if (
                typeof timeout !== "number" ||
                !Number.isSafeInteger(timeout) ||
                timeout < 1 ||
                timeout > 30000 ||
                typeof url !== "string" ||
                !/^https?:\/\//i.test(url)
            )
                throw Error("Invalid group test");
            options.timeout = timeout + 1000;
            options.params = { timeout, url };
        }
        const args = request.args.slice();
        if (optionIndex >= 0) args[optionIndex] = options;
        if (name === "testProxyDelay" && request.provider)
            args[2] = { name: String(this.#record(request.provider).name) };
        return { operation: name, id, args, abort };
    }
    /** @param {unknown} value @returns {Record<string,unknown>} */
    #record(value) {
        return value && typeof value === "object" && !Array.isArray(value)
            ? /** @type {Record<string,unknown>} */ (value)
            : {};
    }
    /** @param {unknown} error */
    failure(error) {
        const source = this.#record(error),
            response = this.#record(source.response);
        return {
            ok: false,
            error: {
                message: "Controller request failed",
                code: typeof source.code === "string" ? source.code : undefined,
                response:
                    typeof response.status === "number" ? { status: response.status, data: response.data } : undefined
            }
        };
    }
}

/** Owns request identities within one dashboard generation. */
class ControllerApiSession {
    generation = 0;
    /** @type {Map<number,ControllerRequest>} */
    #requests = new Map();
    /** @param {ControllerRequest} request */
    reserve(request) {
        if (this.#requests.has(request.id)) throw Error("Invalid controller request identity");
        this.#requests.set(request.id, request);
    }
    /** @param {unknown} id */
    cancel(id) {
        if (typeof id === "number") this.#requests.get(id)?.abort.abort();
    }
    retire() {
        this.generation++;
        for (const request of this.#requests.values()) {
            // Reload cannot undo an accepted PUT. Its FIFO barrier must settle
            // before a replacement page can apply another configuration.
            if (request.operation !== "putConfig") request.abort.abort();
        }
        this.#requests.clear();
    }
    /** @param {ControllerRequest} request */
    complete(request) {
        if (this.#requests.get(request.id) === request) this.#requests.delete(request.id);
    }
}

/** Serializes writes to the single core across reloads and window replacements. */
class ControllerConfigApplyQueue {
    #applying = Promise.resolve();
    /** @param {()=>Promise<ControllerResponse>} apply */
    enqueue(apply) {
        const pending = this.#applying.then(apply);
        this.#applying = pending.then(
            () => undefined,
            () => {
                // The originating caller observes failures; later writes still run.
            }
        );
        return pending;
    }
}

/** Owns controller requests, cancellation, configuration ordering and page lifetime. */
class ControllerApiGateway {
    #dependencies;
    #policy = new ControllerApiRequestPolicy();
    #configuration = new ControllerConfigApplyQueue();
    /** @type {WeakMap<ControllerOwner,ControllerApiSession>} */
    #sessions = new WeakMap();
    /** @type {Set<ControllerApiSession>} */
    #activeSessions = new Set();
    /** @type {ControllerOwner|undefined} */
    #owner;
    #closed = false;
    /** @param {ControllerGatewayDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
        if (dependencies.app) registerQuitCleanup(dependencies.app, () => this.close());
    }
    /** @param {ControllerEvent} event */
    #authorized(event) {
        const owner = this.#dependencies.getMainWindow()?.webContents;
        return (
            !this.#closed &&
            owner &&
            !owner.isDestroyed?.() &&
            event.sender === owner &&
            event.senderFrame === owner.mainFrame
        );
    }
    /** @param {ControllerOwner} owner */
    #sessionFor(owner) {
        if (this.#owner !== owner) {
            if (this.#owner) this.#sessions.get(this.#owner)?.retire();
            this.#owner = owner;
        }
        let session = this.#sessions.get(owner);
        if (!session) {
            session = new ControllerApiSession();
            const observed = session;
            this.#sessions.set(owner, observed);
            this.#activeSessions.add(observed);
            new DashboardDocumentLifetime(owner, () => observed.retire());
            owner.once?.("destroyed", () => {
                this.#activeSessions.delete(observed);
                this.#sessions.delete(owner);
            });
        }
        return session;
    }
    /** @param {ControllerEvent} event @param {unknown} id */
    cancel(event, id) {
        if (this.#authorized(event)) this.#sessionFor(event.sender).cancel(id);
    }
    /** @param {ControllerEvent} event @param {unknown} operation @param {unknown} [input] */
    async execute(event, operation, input) {
        if (!this.#authorized(event)) throw Error("Controller request did not originate from the dashboard main frame");
        const request = this.#policy.prepare(operation, input);
        const session = this.#sessionFor(event.sender),
            generation = session.generation;
        session.reserve(request);
        const current = () =>
            this.#authorized(event) && generation === session.generation && !request.abort.signal.aborted;
        /** @type {(()=>void)|undefined} */
        let release;
        try {
            const invoke = () => {
                if (!current()) throw Object.assign(Error("Obsolete controller request"), { code: "ERR_CANCELED" });
                const method = this.#dependencies.clashApi[request.operation];
                if (!method) throw Error("Unsupported controller operation");
                // The request policy has already checked the operation-specific argument list.
                return Reflect.apply(method, this.#dependencies.clashApi, request.args);
            };
            let response;
            if (request.operation === "putConfig") {
                release = this.#dependencies.activity?.begin();
                response = await this.#configuration.enqueue(invoke);
            } else if (request.operation === "setRuleDisabled" || request.operation === "testGroupDelay")
                response = await this.#configuration.enqueue(invoke);
            else response = await invoke();
            if (!current()) throw Object.assign(Error("Obsolete controller request"), { code: "ERR_CANCELED" });
            if (request.operation === "putConfig" && response.status === 204)
                this.#dependencies.onConfigApplied?.(request.args[0]);
            // Never return Axios transport handles, request options or credentials.
            return { ok: true, value: { status: response.status, data: response.data } };
        } catch (error) {
            return this.#policy.failure(error);
        } finally {
            release?.();
            session.complete(request);
        }
    }
    close() {
        if (this.#closed) return;
        this.#closed = true;
        for (const session of this.#activeSessions) session.retire();
        this.#activeSessions.clear();
    }
}
module.exports = { ControllerApiGateway, ControllerApiSession, ControllerConfigApplyQueue, ControllerApiRequestPolicy };
