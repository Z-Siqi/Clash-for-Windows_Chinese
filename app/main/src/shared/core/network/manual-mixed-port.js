// @ts-check
"use strict";

const { parsePort } = require("./tcp-port");
const { applyAndVerifyMixedPort } = require("./mixed-port-recovery");

class ManualMixedPort {
    /** @param {import("./mixed-port-recovery").PortApi} clashApi */
    async #readPort(clashApi) {
        const response = await clashApi.getConfig({ timeout: 1000 });
        const port = response.data?.["mixed-port"];
        if (response.status !== 200 || (port !== 0 && parsePort(port) === null))
            throw new Error("Core port is unavailable");
        return /** @type {number} */ (port);
    }

    /** @param {string} reason @param {number|undefined} [actualPort] */
    #failure(reason, actualPort) {
        return Object.assign(new Error(reason), { reason, actualPort });
    }

    /** @param {{clashApi:import("./mixed-port-recovery").PortApi,port:number,checkAvailable:(port:number)=>boolean|Promise<boolean>,persist:(port:number)=>Promise<unknown>,sleep:(ms:number)=>Promise<unknown>}} options */
    async setManualMixedPort({ clashApi, port, checkAvailable, persist, sleep }) {
        if (parsePort(port) === null) throw this.#failure("unavailable");
        const previous = await this.#readPort(clashApi);
        // Choosing the actual current port still makes a random startup port fixed.
        // Do not probe or rebind our own listener, even if the page display is stale.
        if (port === previous) {
            try {
                await persist(port);
            } catch {
                throw this.#failure("persist", previous);
            }
            return port;
        }
        if ((await checkAvailable(port)) === false) throw this.#failure("unavailable", previous);
        let reason = "apply";
        try {
            if (!(await applyAndVerifyMixedPort({ clashApi, port, sleep }))) throw this.#failure(reason);
            reason = "persist";
            await persist(port);
            return port;
        } catch (_error) {
            // A transport error may arrive after the core changed listeners.
            let actual = await this.#readPort(clashApi).catch(() => undefined);
            if (actual !== previous) {
                try {
                    const response = await clashApi.patchConfig({ "mixed-port": previous });
                    if (response.status === 204) actual = await this.#readPort(clashApi);
                } catch {
                    actual = await this.#readPort(clashApi).catch(() => undefined);
                }
            }
            throw this.#failure(actual === previous ? reason : "rollback", actual);
        }
    }
}

const policy = new ManualMixedPort();

module.exports = { ManualMixedPort, setManualMixedPort: policy.setManualMixedPort.bind(policy) };
