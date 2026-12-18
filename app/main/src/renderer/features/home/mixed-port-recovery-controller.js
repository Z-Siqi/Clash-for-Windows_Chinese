// @ts-check
"use strict";

const { confirmMixedPortConflict, recoverWithRandomPort } = require("../../../shared/core/network/mixed-port-recovery");
const { setManualMixedPort } = require("../../../shared/core/network/manual-mixed-port");

/** @typedef {import("../../../shared/core/network/mixed-port-recovery").PortApi} PortApi */
/** @typedef {{busy: boolean, connected: boolean, mixedPort: number, generation: number}} PortState */
/** @typedef {"rollback" | "persist" | "unavailable" | "random"} PortFailure */
/**
 * @typedef {object} PortRecoveryDependencies
 * @property {{read: () => PortState, busy: (value: boolean) => void, commit: (port: number, manual: boolean) => void | Promise<void>, actual: (port: number) => void}} state
 * @property {{api: () => PortApi, available: (port: number) => Promise<boolean | null>, random: () => Promise<number>}} core
 * @property {{save: (port: number, manual?: boolean) => Promise<unknown>}} persistence
 * @property {{show: () => Promise<unknown>, choose: () => Promise<"manual" | "random" | "cancel">, manual: () => Promise<number | null>, failure: (reason: PortFailure) => Promise<unknown>, recovered: (port: number) => void}} view
 * @property {{sleep: (delay: number) => Promise<unknown>}} time
 * @property {{recover: () => Promise<unknown>}} [actions]
 */

class MixedPortRecoveryController {
    /** @param {PortRecoveryDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
        this.closed = false;
        this.running = false;
        /** @type {Promise<boolean> | undefined} */
        this.checking = undefined;
    }
    /** @param {number} generation */
    current(generation) {
        return !this.closed && this.dependencies.state.read().generation === generation;
    }
    check() {
        if (!this.checking)
            this.checking = this.checkOnce().finally(() => {
                this.checking = undefined;
            });
        return this.checking;
    }
    async checkOnce() {
        const { state, core, time } = this.dependencies;
        const before = state.read();
        if (this.closed || before.busy || !before.connected || before.mixedPort !== 0) return false;
        const confirmed = await confirmMixedPortConflict({ clashApi: core.api(), sleep: time.sleep });
        const after = state.read();
        if (!confirmed || !this.current(before.generation) || after.busy || !after.connected || after.mixedPort !== 0)
            return false;
        // Confirmation and direct user requests share the public operation adapter.
        if (this.dependencies.actions) await this.dependencies.actions.recover();
        else await this.recover();
        return true;
    }
    async recover() {
        if (this.closed || this.running) return;
        const { state, core, time, view, persistence } = this.dependencies;
        const generation = state.read().generation;
        this.running = true;
        state.busy(true);
        try {
            await view.show();
            while (this.current(generation) && state.read().mixedPort === 0) {
                const choice = await view.choose();
                if (!this.current(generation) || choice === "cancel") return;
                const manual = choice === "manual";
                let port;
                if (manual) {
                    port = await view.manual();
                    if (port === null || !this.current(generation)) return;
                    try {
                        await setManualMixedPort({
                            clashApi: core.api(),
                            port,
                            checkAvailable: async (value) => (await core.available(value)) === true,
                            sleep: time.sleep,
                            persist: (/** @type {number} */ value) => persistence.save(value, true)
                        });
                    } catch (error) {
                        const details = error && typeof error === "object" ? error : {};
                        const reason = "reason" in details ? details.reason : undefined;
                        if (!this.current(generation)) return;
                        await view.failure(reason === "rollback" || reason === "persist" ? reason : "unavailable");
                        if (reason === "rollback") {
                            if ("actualPort" in details && typeof details.actualPort === "number")
                                state.actual(details.actualPort);
                            return;
                        }
                        continue;
                    }
                } else {
                    try {
                        port = await recoverWithRandomPort({
                            getPort: core.random,
                            // The injected mixed-port probe owns native socket access.
                            checkPort: async (/** @type {number} */ value) => (await core.available(value)) !== false,
                            clashApi: core.api(),
                            sleep: time.sleep
                        });
                    } catch (_error) {
                        if (this.current(generation)) await view.failure("random");
                        continue;
                    }
                    await persistence.save(port, false);
                }
                if (!this.current(generation)) return;
                await state.commit(port, manual);
                if (!this.current(generation)) return;
                view.recovered(port);
                return;
            }
        } finally {
            this.running = false;
            if (!this.closed) state.busy(false);
        }
    }
    dispose() {
        if (this.closed) return;
        this.closed = true;
        if (this.running) this.dependencies.state.busy(false);
    }
}
module.exports = { MixedPortRecoveryController };
