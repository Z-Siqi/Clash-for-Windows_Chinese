// @ts-check
"use strict";

const { parsePort, storedMixedPort } = require("./tcp-port");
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

    /** @param {{port:number,write:(value:number,expected:number|"missing")=>Promise<unknown>,read:()=>Promise<unknown>,fix:()=>Promise<unknown>}} options */
    async saveManualMixedPort({ port, write, read, fix }) {
        if (typeof port !== "number" || parsePort(port) === null) throw this.#failure("unavailable");
        const readPort = async () => storedMixedPort(await read().catch(() => null));
        // A manual edit can begin after another program edited config.yaml.
        // The previous listener and the port to restore on disk are independent.
        const previous = await readPort();
        if (previous === null) throw this.#failure("unconfirmed");
        try {
            await write(port, previous);
        } catch {
            // A rejected reply does not say whether the file was replaced.
            const saved = await readPort();
            if (saved !== port) throw this.#failure(saved !== null && saved === previous ? "persist" : "unconfirmed");
        }
        try {
            if ((await fix()) === false) throw this.#failure("unconfirmed");
        } catch (error) {
            if (error && typeof error === "object" && "reason" in error && error.reason === "unconfirmed") throw error;
            // Restore only a known old value while our own port is still on
            // disk. A newer value may belong to an external editor.
            const current = await readPort();
            if (typeof previous !== "number" || parsePort(previous) === null) throw this.#failure("unconfirmed");
            if (current !== previous) {
                if (current !== port) throw this.#failure("unconfirmed");
                try {
                    await write(previous, port);
                } catch {
                    if ((await readPort()) !== previous) throw this.#failure("unconfirmed");
                }
            }
            throw this.#failure("persist");
        }
    }

    /** @param {{clashApi:import("./mixed-port-recovery").PortApi,port:number,checkAvailable:(port:number)=>boolean|null|Promise<boolean|null>,persist:(port:number)=>Promise<unknown>,sleep:(ms:number)=>Promise<unknown>}} options */
    async setManualMixedPort({ clashApi, port, checkAvailable, persist, sleep }) {
        if (typeof port !== "number" || parsePort(port) === null) throw this.#failure("unavailable");
        const previous = await this.#readPort(clashApi).catch(() => {
            throw this.#failure("check");
        });
        // Choosing the actual current port still makes a random startup port fixed.
        // Do not probe or rebind our own listener, even if the page display is stale.
        if (port !== previous) {
            let available;
            try {
                available = await checkAvailable(port);
            } catch {
                throw this.#failure("check", previous);
            }
            if (available !== true) throw this.#failure(available === false ? "unavailable" : "unknown", previous);
        }
        let reason = "apply";
        try {
            if (port !== previous && !(await applyAndVerifyMixedPort({ clashApi, port, sleep })))
                throw this.#failure(reason);
            reason = "persist";
            await persist(port);
            return port;
        } catch (error) {
            // A transport error may arrive after the core changed listeners.
            let actual = await this.#readPort(clashApi).catch(() => undefined);
            if (reason === "persist") {
                if (actual !== previous && actual !== port) throw this.#failure("verify", actual ?? -1);
                if (error && typeof error === "object" && "reason" in error && error.reason === "unconfirmed")
                    reason = "unconfirmed";
            }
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

module.exports = {
    ManualMixedPort,
    setManualMixedPort: policy.setManualMixedPort.bind(policy),
    saveManualMixedPort: policy.saveManualMixedPort.bind(policy)
};
