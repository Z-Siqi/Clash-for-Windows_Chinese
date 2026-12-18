// @ts-check
"use strict";
/** @typedef {{changed:boolean,interfaceIndex:number,originalMetric:number,appliedMetric:number}} MulticastLease */
/** @typedef {{childProcess:Pick<typeof import('node:child_process'),'execFile'>,path:Pick<typeof import('node:path'),'join'>,filesPath:string,logger:{warn?:(message:string)=>unknown}}} MulticastDependencies */

/** Validates the exact interface/metric values that can authorize compensation. */
class MulticastLeasePolicy {
    /** @param {string} output @returns {MulticastLease} */
    parse(output) {
        /** @type {unknown} */
        const parsed = JSON.parse(output.trim());
        if (!parsed || typeof parsed !== "object") throw Error("Invalid TAP multicast route lease");
        const lease = /** @type {Record<string,unknown>} */ (parsed);
        if (
            typeof lease.changed !== "boolean" ||
            typeof lease.interfaceIndex !== "number" ||
            !Number.isInteger(lease.interfaceIndex) ||
            lease.interfaceIndex < 1 ||
            ![lease.originalMetric, lease.appliedMetric].every(
                (value) => typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 65535
            )
        )
            throw Error("Invalid TAP multicast route lease");
        return {
            changed: lease.changed,
            interfaceIndex: lease.interfaceIndex,
            originalMetric: /** @type {number} */ (lease.originalMetric),
            appliedMetric: /** @type {number} */ (lease.appliedMetric)
        };
    }
}

/** Owns bounded native route operations and compensation of partial acquisitions. */
class MulticastRoutes {
    #dependencies;
    #arguments;
    #policy = new MulticastLeasePolicy();
    /** @param {MulticastDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
        const script = dependencies.path.join(
            dependencies.filesPath,
            "win",
            "common",
            "tun2socks",
            "multicast_route.ps1"
        );
        this.#arguments = ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script];
    }
    /** @param {string[]} parameters @param {number} [timeout] @returns {Promise<string>} */
    #execute(parameters, timeout = 3000) {
        return new Promise((resolve, reject) =>
            this.#dependencies.childProcess.execFile(
                "powershell.exe",
                [...this.#arguments, ...parameters],
                { windowsHide: true, timeout, maxBuffer: 4096 },
                (error, stdout = "") => {
                    if (error) reject(Object.assign(error, { routeOutput: String(stdout) }));
                    else resolve(String(stdout));
                }
            )
        );
    }
    /** @param {MulticastLease|null|undefined} lease */
    async release(lease) {
        if (!lease?.changed) return;
        // Revalidate the lease at the native boundary, including injected collaborators.
        const value = this.#policy.parse(JSON.stringify(lease));
        await this.#execute([
            "-Action",
            "Release",
            "-InterfaceIndex",
            String(value.interfaceIndex),
            "-OriginalMetric",
            String(value.originalMetric),
            "-AppliedMetric",
            String(value.appliedMetric)
        ]);
    }
    /** @param {number} [timeout] @returns {Promise<MulticastLease|null>} */
    async acquire(timeout = 3000) {
        try {
            return this.#policy.parse(await this.#execute(["-Action", "Acquire"], timeout));
        } catch (error) {
            /** @type {MulticastLease|null} */
            let retained = null;
            if (
                error instanceof Error &&
                "routeOutput" in error &&
                typeof error.routeOutput === "string" &&
                error.routeOutput
            ) {
                try {
                    const lease = this.#policy.parse(error.routeOutput);
                    try {
                        await this.release(lease);
                    } catch (_restoreError) {
                        retained = lease;
                        this.#dependencies.logger.warn?.(
                            "Could not restore TAP multicast route after preparation failed"
                        );
                    }
                } catch (_invalidLease) {
                    /* Invalid output cannot authorize route changes; packet filtering remains active. */
                }
            }
            // Existing non-admin TAP use retains packet filtering even without route bypass.
            this.#dependencies.logger.warn?.(
                "TAP multicast route bypass is unavailable; packet filtering remains enabled"
            );
            // Failed compensation retains its lease so process cleanup can retry it.
            return retained;
        }
    }
}
/** @param {MulticastDependencies} dependencies */
function createMulticastRoutes(dependencies) {
    return new MulticastRoutes(dependencies);
}
module.exports = { createMulticastRoutes, MulticastRoutes, MulticastLeasePolicy };
