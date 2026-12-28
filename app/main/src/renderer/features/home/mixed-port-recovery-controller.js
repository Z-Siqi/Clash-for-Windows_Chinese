// @ts-check
"use strict";

const {
    confirmMixedPortConflict,
    recoverWithRandomPort,
    readActiveMixedPort
} = require("../../../shared/core/network/mixed-port-recovery");
const { setManualMixedPort } = require("../../../shared/core/network/manual-mixed-port");

/** @typedef {import("../../../shared/core/network/mixed-port-recovery").PortApi} PortApi */
/** @typedef {{busy: boolean, connected: boolean, mixedPort: number, generation: number}} PortState */
/** @typedef {"rollback" | "persist" | "unavailable" | "unknown" | "check" | "random" | "unsaved" | "unconfirmed" | "files" | "verify"} PortFailure */
/**
 * @typedef {object} PortRecoveryDependencies
 * @property {{read: () => PortState, busy: (value: boolean) => void, commit: (port: number, manual: boolean) => void | Promise<void>, actual: (port: number) => void}} state
 * @property {{api: () => PortApi, available: (port: number) => Promise<boolean | null>, random: () => Promise<number>}} core
 * @property {{save: (port: number, manual?: boolean) => Promise<unknown>, read?: () => Promise<number|null>}} persistence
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
                /** @type {number|null} */
                let saved;
                if (manual) {
                    port = await view.manual();
                    if (port === null || !this.current(generation)) return;
                    try {
                        await setManualMixedPort({
                            clashApi: core.api(),
                            port,
                            checkAvailable: (value) => core.available(value),
                            sleep: time.sleep,
                            persist: (/** @type {number} */ value) => persistence.save(value, true)
                        });
                        saved = port;
                    } catch (error) {
                        const details = error && typeof error === "object" ? error : {};
                        const reason = "reason" in details ? details.reason : undefined;
                        if (!this.current(generation)) return;
                        if (reason === "verify" || reason === "unconfirmed" || reason === "rollback") {
                            if ("actualPort" in details && typeof details.actualPort === "number")
                                state.actual(details.actualPort);
                            await view.failure(reason === "unconfirmed" ? "files" : reason);
                            return;
                        }
                        await view.failure(
                            reason === "persist" || reason === "unknown" || reason === "check" ? reason : "unavailable"
                        );
                        continue;
                    }
                } else {
                    /** @type {PortFailure} */
                    let failure = "random";
                    try {
                        port = await recoverWithRandomPort({
                            getPort: core.random,
                            // A different port cannot resolve an unknown bind scope.
                            checkPort: async (value) => {
                                failure = "check";
                                const available = await core.available(value);
                                if (available === null) {
                                    failure = "unknown";
                                    throw Error("Cannot verify mixed port");
                                }
                                failure = "random";
                                return available === true;
                            },
                            clashApi: core.api(),
                            sleep: time.sleep
                        });
                    } catch (_error) {
                        if (this.current(generation)) await view.failure(failure);
                        continue;
                    }
                    if (!this.current(generation)) return;
                    saved = port;
                    try {
                        await persistence.save(port, false);
                    } catch {
                        // The write may already have committed before its reply
                        // was lost. Never retry, roll back to zero or rewrite a
                        // different value from an external editor.
                        if (!this.current(generation)) return;
                        saved = (await persistence.read?.().catch(() => null)) ?? null;
                    }
                }
                if (!this.current(generation)) return;
                // Disk access can outlive a listener change in the same
                // core. A newer status observation also wins over this GET.
                const beforeRead = state.read().mixedPort;
                const actual = await readActiveMixedPort(core.api());
                if (!this.current(generation)) return;
                const observed = state.read().mixedPort;
                if ((observed !== beforeRead && observed !== port) || actual !== port) {
                    if (observed === beforeRead) state.actual(actual ?? -1);
                    await view.failure("verify");
                    return;
                }
                if (saved !== port) {
                    state.actual(port);
                    await view.failure(saved === null ? "unconfirmed" : "unsaved");
                    return;
                }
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
