// @ts-check
"use strict";
/** @typedef {{address:string,family?:string,internal?:boolean,mac?:string,netmask?:string,scopeid?:number}} NetworkAddress */
/** @typedef {Record<string,NetworkAddress[]|undefined>} NetworkAddresses */
/** @typedef {{type:string,code:string}} NetworkChange */
/** @typedef {(error:unknown,change?:NetworkChange)=>void} NetworkListener */
/** @typedef {{networkInterfaces:()=>NetworkAddresses,setIntervalFn?:typeof setInterval,clearIntervalFn?:typeof clearInterval,intervalMs?:number}} NetworkMonitorDependencies */

/** Defines the stable interface data that can trigger an SSID policy refresh. */
class NetworkSnapshotPolicy {
    /** @param {NetworkAddresses} interfaces */
    serialize(interfaces) {
        return JSON.stringify(
            Object.keys(interfaces)
                .sort()
                .map((name) => [
                    name,
                    (interfaces[name] || [])
                        .map((address) => ({
                            address: address.address,
                            family: address.family,
                            internal: address.internal,
                            mac: address.mac,
                            netmask: address.netmask,
                            scopeid: address.scopeid
                        }))
                        .sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)))
                ])
        );
    }
}

/** Owns polling only while active subscribers need network changes. */
class NetworkChangeMonitor {
    #dependencies;
    #policy = new NetworkSnapshotPolicy();
    /** @type {Set<NetworkListener>} */ #listeners = new Set();
    /** @type {ReturnType<typeof setInterval>|null} */ #timer = null;
    /** @type {string|null} */ #previousSnapshot = null;
    /** @param {NetworkMonitorDependencies} dependencies */
    constructor({
        networkInterfaces,
        setIntervalFn = setInterval,
        clearIntervalFn = clearInterval,
        intervalMs = 2000
    }) {
        this.#dependencies = { networkInterfaces, setIntervalFn, clearIntervalFn, intervalMs };
        this.poll = this.poll.bind(this);
        this.stop = this.stop.bind(this);
    }
    poll() {
        try {
            const snapshot = this.#policy.serialize(this.#dependencies.networkInterfaces() || {});
            const changed = this.#previousSnapshot !== null && snapshot !== this.#previousSnapshot;
            this.#previousSnapshot = snapshot;
            if (changed) this.#notify(null, { type: "network", code: "network_interfaces_changed" });
        } catch (error) {
            this.#notify(error);
        }
    }
    /** @param {unknown} error @param {NetworkChange} [change] */
    #notify(error, change) {
        for (const listener of [...this.#listeners]) {
            try {
                listener(error, change);
            } catch (_failure) {
                // A retired consumer must not escape the timer or break peers.
                this.#listeners.delete(listener);
            }
        }
        if (this.#listeners.size === 0) this.stop();
    }
    #start() {
        if (this.#timer !== null) return;
        this.poll();
        if (this.#listeners.size === 0) return;
        this.#timer = this.#dependencies.setIntervalFn(this.poll, this.#dependencies.intervalMs);
        this.#timer.unref?.();
    }
    /** @param {NetworkListener} listener */
    subscribe(listener) {
        if (typeof listener !== "function") throw TypeError("Network change listener must be a function");
        this.#listeners.add(listener);
        try {
            this.#start();
        } catch (error) {
            this.#listeners.delete(listener);
            if (this.#listeners.size === 0) this.stop();
            throw error;
        }
        return () => {
            this.#listeners.delete(listener);
            if (this.#listeners.size === 0) this.stop();
        };
    }
    stop() {
        if (this.#timer !== null) this.#dependencies.clearIntervalFn(this.#timer);
        this.#timer = null;
        this.#previousSnapshot = null;
    }
}
/** @param {()=>NetworkAddresses} networkInterfaces */
function createNetworkSnapshot(networkInterfaces) {
    return new NetworkSnapshotPolicy().serialize(networkInterfaces() || {});
}
/** @param {NetworkMonitorDependencies} dependencies */
function createNetworkChangeMonitor(dependencies) {
    return new NetworkChangeMonitor(dependencies);
}
module.exports = { NetworkSnapshotPolicy, NetworkChangeMonitor, createNetworkSnapshot, createNetworkChangeMonitor };
