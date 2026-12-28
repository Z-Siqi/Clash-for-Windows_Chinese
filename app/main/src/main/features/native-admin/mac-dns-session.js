// @ts-check
"use strict";

const { isIP } = require("node:net");
const { randomUUID } = require("node:crypto");
const { DashboardDocumentLifetime } = require("../../core/native/dashboard-document-lifetime");

/** @typedef {{scope:string,servers:string[]}} DnsSnapshot */
/** @typedef {(args:string[])=>Promise<false|{success:boolean,output:unknown}>} MacCommand */
/** @typedef {{home:string,owner:object,frame:object,current:()=>boolean,run:MacCommand}} DnsRequest */

/** @param {DnsSnapshot|null} actual @param {DnsSnapshot} expected */
function matches(actual, expected) {
    return actual?.scope === expected.scope && actual.servers.join(",") === expected.servers.join(",");
}

/** The service writes a single list across all services. Keep its original
 * snapshot here, never in a page that may be reloaded while TUN is active. */
class MacDnsSession {
    /** @type {{home:string,baseline:DnsSnapshot,applied:DnsSnapshot,confirmed:boolean,run:MacCommand}|undefined} */
    #change;
    /** @type {{home:string,frame:object,before:DnsSnapshot,id:string}|undefined} */
    #prepared;
    /** @type {Promise<unknown>|undefined} */
    #pending;
    /** @type {DashboardDocumentLifetime|undefined} */
    #document;
    /** @type {object|undefined} */
    #owner;

    hasChange() {
        return !!(this.#pending || this.#change);
    }
    /** @param {(home:string)=>string[]|null|undefined} [getReset] */
    async restoreOnBlockedExit(getReset) {
        await this.#pending?.catch(() => undefined);
        const change = this.#change;
        if (!change) return true;
        if (!getReset || !change.confirmed) return false;
        const servers = getReset(change.home);
        if (servers === null) return false;
        return this.#restore(change.run, () => this.#change === change && !this.#pending, servers);
    }

    /** @param {DnsRequest} request @param {string} action @param {Record<string,unknown>} payload */
    execute(request, action, payload) {
        const { owner, current } = request;
        if (owner !== this.#owner) {
            this.#document?.dispose();
            this.#prepared = undefined;
            this.#owner = owner;
            this.#document = new DashboardDocumentLifetime(owner, () => {
                this.#prepared = undefined;
                this.#document?.dispose();
                this.#document = undefined;
                this.#owner = undefined;
            });
        }
        const document = this.#document;
        const active = () => !!document && document === this.#document && current();
        // A later document must wait for even a retired page's outstanding
        // write and readback. Retirement only prevents new writes.
        const task = (this.#pending || Promise.resolve())
            .catch(() => undefined)
            .then(() => {
                if (!active()) throw Error("DNS request is no longer current");
                return this.#perform({ ...request, current: active }, action, payload);
            })
            .finally(() => {
                if (this.#pending === task) this.#pending = undefined;
            });
        this.#pending = task;
        return task;
    }

    /** @param {DnsRequest} request @param {string} action @param {Record<string,unknown>} payload */
    async #perform({ home, frame, current, run }, action, payload) {
        const { purpose, prepared, addresses } = payload;
        const pending = this.#prepared;
        this.#prepared = undefined;
        // Neither a baseline nor a service key is ever supplied by a page.
        const keys = ["clashPath", "filesPath"];
        if (action === "set") keys.push("addresses");
        if (purpose !== undefined) keys.push("purpose");
        if (prepared !== undefined && (purpose === "prepare" || (action === "set" && purpose === undefined)))
            keys.push("prepared");
        if (Object.keys(payload).some((key) => !keys.includes(key))) throw Error("Invalid DNS request");
        if (purpose === undefined && prepared === undefined) {
            // Legacy commands stay available, but an independent write cannot
            // qualify as an acknowledged, recoverable profile change.
            if (action !== "query" && this.#change) this.#change.confirmed = false;
            return run(["-dns", action === "set" ? /** @type {string[]} */ (addresses).join(",") : action]);
        }
        if (this.#change && home !== this.#change.home) throw Error("DNS ownership is unavailable");
        if (
            prepared !== undefined &&
            (!pending || pending.id !== prepared || pending.frame !== frame || pending.home !== home)
        )
            throw Error("DNS preflight is no longer current");
        if (action === "query" && purpose === "inspect") {
            const value = await this.#query(run);
            return {
                success: !!value,
                changed: !!this.#change,
                addresses: value?.servers.filter((address) => isIP(address))
            };
        }
        if (action === "query" && purpose === "prepare") {
            const before = await this.#verified(run);
            // An interleaved network review can outlast the original query.
            // Recheck both scope and value, without replacing the observed baseline.
            if (before && current() && (prepared === undefined || (pending && matches(before, pending.before))))
                this.#prepared = { id: randomUUID(), before, home, frame };
            return { changed: !!this.#change, prepared: this.#prepared?.id };
        }
        let success;
        if (action === "set" && prepared !== undefined && pending) {
            success = await this.#apply(home, run, pending.before, /** @type {string[]} */ (addresses));
        } else if (
            (action === "set" && purpose === "custom") ||
            (action === "reset" && (purpose === "restore" || purpose === "custom"))
        ) {
            const target = action === "set" ? /** @type {string[]} */ (addresses) : [];
            success = await this.#restore(run, current, purpose === "custom" ? target : undefined);
        } else throw Error("Invalid DNS request");
        return { success, changed: !!this.#change };
    }

    /** @param {MacCommand} run @param {string[]} addresses */
    async #set(run, addresses) {
        const result = await run(["-dns", addresses.length ? addresses.join(",") : "reset"]).catch(() => null);
        return result && result.success === true;
    }

    /** @param {MacCommand} run */
    async #query(run) {
        const result = await run(["-dns", "query"]).catch(() => null);
        const output = result && result.success && typeof result.output === "string" ? result.output.trim() : "";
        if (!output.endsWith(";")) return null;
        // sysproxy can return a row per service, but its set command accepts
        // only one list. Differing lists cannot be restored independently.
        const keys = new Set();
        let servers;
        for (const row of output.slice(0, -1).split(";")) {
            const match = /^([^=\r\n]+)=([^=\r\n]*)$/.exec(row.trim());
            const key = match?.[1].trim();
            if (!match || !key || keys.has(key)) return null;
            keys.add(key);
            // Only an explicit empty value represents an automatic list.
            const addresses = match[2] ? match[2].split(",").map((value) => value.trim()) : [];
            if (servers && servers.join(",") !== addresses.join(",")) {
                // Unlike a failed query, this proves that at least one
                // service changed after our last uniform write.
                if (this.#change) this.#change.confirmed = false;
                return null;
            }
            servers = addresses;
        }
        const actual = servers ? { scope: JSON.stringify([...keys].sort()), servers } : null;
        if (actual && this.#change && !matches(actual, this.#change.applied)) this.#change.confirmed = false;
        return actual;
    }
    /** @param {MacCommand} run */
    async #verified(run) {
        const value = await this.#query(run);
        return value && value.servers.length <= 16 && value.servers.every((address) => isIP(address)) ? value : null;
    }

    /** @param {string} home @param {MacCommand} run @param {DnsSnapshot} before @param {string[]} addresses */
    async #apply(home, run, before, addresses) {
        const prior = this.#change;
        if (prior && (!prior.confirmed || !matches(before, prior.applied))) return false;
        const applied = { scope: before.scope, servers: [...addresses] };
        if (matches(before, applied)) return true;
        const change = { home, baseline: prior?.baseline || before, applied, confirmed: false, run };
        this.#change = change;
        const acknowledged = await this.#set(run, addresses);
        const observed = await this.#verified(run);
        if (matches(observed, before)) this.#change = prior;
        change.confirmed = acknowledged === true && matches(observed, applied);
        return change.confirmed;
    }

    /** @param {MacCommand} run @param {()=>boolean} current @param {string[]|undefined} custom */
    async #restore(run, current, custom) {
        const change = this.#change;
        if (!change) return true;
        const observed = await this.#verified(run);
        if (!observed || !current()) return false;
        if (matches(observed, change.baseline)) {
            this.#change = undefined;
            return true;
        }
        if (!change.confirmed || !matches(observed, change.applied)) return false;
        const target = custom ?? change.baseline.servers;
        const expected = { scope: observed.scope, servers: [...target] };
        if (!matches(observed, expected)) {
            if (!(await this.#set(run, target)) || !matches(await this.#verified(run), expected)) return false;
        }
        this.#change = undefined;
        return true;
    }
}
module.exports = { MacDnsSession };
