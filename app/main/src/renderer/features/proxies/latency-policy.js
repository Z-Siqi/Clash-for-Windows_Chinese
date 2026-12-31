// @ts-check
"use strict";

/** @param {unknown} value @returns {value is number} */
const validDelay = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0;
const canceled = () => Object.assign(new Error("Latency test was superseded"), { code: "ERR_CANCELED" });

/** @typedef {{delay?:number,meanDelay?:number,time?:string}} DelaySample */
/** @typedef {{value:number,firstDelay:number,delay:number,started:number,ended:number,anchor:string|null}} MeanSample */

class LatencyPolicy {
    #now;
    /** @type {unknown[]} */
    #scope = [];
    #scopeRevision = 0;
    /** @type {Map<string,MeanSample>} */
    #means = new Map();
    /** @param {{now?:()=>number}} [dependencies] */
    constructor({ now = Date.now } = {}) {
        this.#now = now;
    }
    /** @param {string} name @param {{name:string}|null} [provider] */
    #keyFor(name, provider) {
        return JSON.stringify([provider?.name || null, name]);
    }
    /** @param {unknown[]} next */
    matchesScope(next) {
        return this.#scope.length === next.length && this.#scope.every((value, index) => value === next[index]);
    }
    /** @param {unknown[]} next */
    setScope(next) {
        if (this.matchesScope(next)) return false;
        this.#means.clear();
        this.#scopeRevision++;
        this.#scope = next;
        return true;
    }
    /** @param {{name:string,provider?:{name:string}|null,core?:string,kind:string,timeout:number,sample:(remaining:number)=>Promise<DelaySample|undefined>,current?:()=>boolean}} query */
    async measure({ name, provider, core, kind, timeout, sample, current = () => true }) {
        const key = this.#keyFor(name, provider),
            started = this.#now(),
            revision = this.#scopeRevision;
        const live = () => {
            if (revision !== this.#scopeRevision || !current()) throw canceled();
        };
        /** @type {DelaySample|undefined} */
        let first, second;
        let secondStart = started;
        try {
            live();
            first = await sample(timeout);
            live();
            // Missing controller data says nothing about the reachability of a node.
            if (!first) return;
            if (kind !== "meanDelay") return validDelay(first.delay) ? first.delay : undefined;
            if (validDelay(first.meanDelay)) {
                this.#means.delete(key);
                return first.meanDelay;
            }
            if (core !== "mihomo" || !validDelay(first.delay)) return first.delay === 0 ? 0 : undefined;
            const remaining = Math.floor(timeout - (this.#now() - started));
            if (Number(first.delay) > 0 && remaining > 0) {
                secondStart = this.#now();
                second = await sample(remaining);
                live();
                if (!validDelay(second?.delay)) return;
            }
        } catch (error) {
            const detail =
                error && typeof error === "object" ? /** @type {{code?:unknown,__CANCEL__?:unknown}} */ (error) : {};
            if (detail.code === "ERR_CANCELED" || detail.__CANCEL__ || !current()) throw canceled();
            if (kind !== "meanDelay" || core !== "mihomo") throw error;
        }
        live();
        const firstDelay = first?.delay ?? 0,
            secondDelay = second?.delay ?? 0;
        const value = firstDelay > 0 && secondDelay > 0 ? Math.round((firstDelay + secondDelay) / 2) : 0;
        this.#means.set(key, {
            value,
            firstDelay,
            delay: second?.delay ?? (secondStart === started ? first?.delay : 0) ?? 0,
            started: secondStart,
            ended: this.#now(),
            anchor: null
        });
        return value;
    }
    /** @param {{name:string,provider?:{name:string}|null,history?:DelaySample[],kind:string}} query */
    read({ name, provider, history = [], kind }) {
        const latest = history[history.length - 1];
        if (kind !== "meanDelay") return validDelay(latest?.delay) ? latest.delay : undefined;
        if (validDelay(latest?.meanDelay)) return latest.meanDelay;
        const key = this.#keyFor(name, provider),
            mean = this.#means.get(key);
        if (!mean) return latest?.delay === 0 ? 0 : undefined;
        if (!latest) return mean.value;
        if (mean.anchor !== null) {
            if (latest.time === mean.anchor) return mean.value;
            this.#means.delete(key);
            return latest.delay === 0 ? 0 : undefined;
        }
        const time = Date.parse(latest.time || "");
        // An older poll can arrive before the paired test's history. Preserve
        // the result until a new history entry can identify the second sample.
        if (Number.isFinite(time) && time < mean.started) return mean.value;
        // The core's wall clock can lead Date.now() by one Windows timer tick.
        // Only tolerate that skew when both consecutive samples identify the pair.
        const previous = history[history.length - 2];
        const paired = mean.value > 0 && previous?.delay === mean.firstDelay;
        if (Number.isFinite(time) && time <= mean.ended + (paired ? 16 : 0) && latest.delay === mean.delay) {
            mean.anchor = latest.time || null;
            return mean.value;
        }
        this.#means.delete(key);
        return latest.delay === 0 ? 0 : undefined;
    }
}

/** @param {{now?:()=>number}} [dependencies] */
function createLatencyPolicy(dependencies) {
    return new LatencyPolicy(dependencies);
}

module.exports = { LatencyPolicy, createLatencyPolicy };
