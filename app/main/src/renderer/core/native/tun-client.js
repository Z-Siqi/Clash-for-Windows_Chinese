// @ts-check
"use strict";
const { RequestIds } = require("./request-ids");
const { bindClientMethods } = require("./client-support");

/** @typedef {{ip?:string,subnet?:string,gateway?:string}} TapInfo */
/** @typedef {{pid?:number}} ProcessHandle */
/**
 * @typedef {{
 *     setup: (install: boolean, tapInfo: TapInfo | null | undefined) => Promise<unknown>;
 *     start: (
 *         mixedPort: number,
 *         tapInfo: TapInfo | null | undefined,
 *         requestId: string,
 *         allowMulticast: boolean,
 *     ) => Promise<ProcessHandle | null>;
 *     cancel: (requestId: string) => Promise<unknown>;
 *     stop: () => Promise<unknown>;
 * }} TunOperations
 */
/** @typedef {{tun:TunOperations,getTapInfo:()=>TapInfo|null|undefined}} TunDependencies */
class TunClient {
    #ids = new RequestIds();
    #deps;
    /** @param {TunDependencies} dependencies */
    constructor(dependencies) {
        this.#deps = dependencies;
        bindClientMethods(this, ["setupTapDevice", "spawnTun2socks", "killSpawned"]);
    }
    /** @param {boolean} install */
    setupTapDevice(install) {
        return this.#deps.tun.setup(install, this.#deps.getTapInfo());
    }
    /** @param {{mixedPort:number,allowMulticast?:boolean,isCurrent?:()=>boolean,signal?:AbortSignal,adopt?:(handle:ProcessHandle|null)=>void}} options */
    async spawnTun2socks({ mixedPort, allowMulticast = false, isCurrent = () => true, signal, adopt }) {
        if (!isCurrent() || signal?.aborted) return null;
        const requestId = String(Date.now()) + "-" + this.#ids.next();
        /** @type {Promise<unknown>|undefined} */ let cancellation;
        const cancel = () => {
            cancellation = Promise.resolve()
                .then(() => this.#deps.tun.cancel(requestId))
                .catch(() => {
                    /* A completed or closed request no longer has a cancellation target. */
                });
        };
        const starting = this.#deps.tun.start(mixedPort, this.#deps.getTapInfo(), requestId, allowMulticast);
        signal?.addEventListener("abort", cancel, { once: true });
        try {
            const processHandle = await starting;
            if (!isCurrent() || signal?.aborted) {
                if (!cancellation) cancel();
                await cancellation;
                return null;
            }
            // Hand off while this request's cancellation ticket still owns the result.
            adopt?.(processHandle);
            return processHandle;
        } finally {
            signal?.removeEventListener("abort", cancel);
        }
    }
    killSpawned() {
        return this.#deps.tun.stop();
    }
}
/** @param {TunDependencies} dependencies */
function createTunClient(dependencies) {
    return Object.freeze(new TunClient(dependencies));
}
module.exports = { TunClient, createTunClient };
