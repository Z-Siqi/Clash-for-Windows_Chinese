// @ts-check
"use strict";

/** @typedef {string | number | symbol} ConnectionState */
/** @typedef {{pid?: number}} CoreProcess */
/** @typedef {{generation: number, controller: number, applyRevision: number, stopping: boolean, initializing: boolean, launching: boolean, restarting: boolean, serviceBusy: boolean, applying: boolean, portRecovery: boolean, proxyOperation: string}} CoreRunState */
/**
 * @typedef {{clashPath: string, binaryPath: string, coreType?: "clash" | "mihomo", logLevel?:
 * import("../../../shared/core/ipc/contracts").CoreLogLevel, isLocalMode: boolean, portableMode: boolean,
 * devMode: boolean, lightweightMode: boolean, clashApi: unknown, startupErrorMessage: string}}
 * CoreStartOptions
 */
/** @typedef {CoreStartOptions & {onLogFile: (file: string) => void, onCoreReady: () => Promise<void>, onServiceFallback: () => Promise<void>}} CoreLaunch */
/** @typedef {{processHandle: CoreProcess | null, lightweightMode: boolean, platform: string}} CoreStopOptions */
/** @typedef {{start: (options: CoreLaunch) => Promise<{processHandle?: CoreProcess | null}>, stop: (options: CoreStopOptions) => Promise<unknown>, getStatus: (api: unknown) => Promise<{connected: boolean, mixedPort: number | undefined}>}} CoreTransport */
/**
 * @typedef {object} CoreRunDependencies
 * @property {{read: () => CoreRunState, next: () => void, restarting: (busy: boolean) => void, launching:
 * (busy: boolean) => void, status: (status: ConnectionState) => void, resetError: () => void, process:
 * (process: CoreProcess | null) => void, mixedPort: (port: number) => void, localFallback: () => void,
 * logFile: (file: string) => void}} state
 * @property {{create: () => CoreTransport, api: () => unknown}} transport
 * @property {{start: () => CoreStartOptions, stop: () => CoreStopOptions}} configuration
 * @property {{stop: () => Promise<unknown>, start: () => Promise<unknown>, ready: () => Promise<boolean>, status: () => Promise<ConnectionState>}} actions
 * @property {{connected: ConnectionState, disconnected: ConnectionState}} statuses
 * @property {{now: () => number, sleep: (milliseconds: number) => Promise<unknown>, readinessTimeout?: number}} time
 * @property {{flush: () => Promise<unknown>}} [persistence]
 */

class HomeCoreRunController {
    /** @param {CoreRunDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
        this.closed = false;
    }
    /** @param {CoreRunState} before @param {boolean} [includeApply] */
    current(before, includeApply = false) {
        const now = this.dependencies.state.read();
        return (
            !this.closed &&
            !now.stopping &&
            before.generation === now.generation &&
            before.controller === now.controller &&
            (!includeApply || before.applyRevision === now.applyRevision)
        );
    }
    /** @param {{initializing?: boolean}} [options] */
    async restart({ initializing = false } = {}) {
        const { state, actions, statuses } = this.dependencies;
        const current = state.read(),
            ownsStartup = initializing && current.initializing;
        if (
            this.closed ||
            current.stopping ||
            current.serviceBusy ||
            current.restarting ||
            current.applying ||
            current.portRecovery ||
            (current.proxyOperation && current.proxyOperation !== "core") ||
            ((current.launching || current.initializing) && !ownsStartup)
        )
            return false;
        state.next();
        state.restarting(true);
        state.launching(true);
        try {
            if (this.dependencies.persistence) await this.dependencies.persistence.flush();
            if (this.closed || state.read().stopping) return false;
            await actions.stop().catch(() => {
                /* The host lifecycle retains final ownership and retries an uncertain stop before starting. */
            });
            if (this.closed || state.read().stopping) return false;
            state.status(statuses.disconnected);
            state.resetError();
            await actions.start();
            if (!ownsStartup) {
                if (!(await actions.ready())) throw Error("Core startup timed out");
                if (this.closed || state.read().stopping) return false;
                state.status(statuses.connected);
            }
            return true;
        } catch (_error) {
            if (!this.closed) state.launching(false);
            return false;
        } finally {
            if (!this.closed) state.restarting(false);
        }
    }
    async stop() {
        if (this.closed) return;
        await this.dependencies.transport.create().stop(this.dependencies.configuration.stop());
        if (!this.closed) this.dependencies.state.process(null);
    }
    async spawn() {
        const { state, transport, configuration, actions } = this.dependencies;
        if (this.closed || state.read().stopping) return;
        if (this.dependencies.persistence) await this.dependencies.persistence.flush();
        if (this.closed || state.read().stopping) return;
        const before = state.read();
        const result = await transport.create().start({
            ...configuration.start(),
            onLogFile: (file) => {
                if (this.current(before)) state.logFile(file);
            },
            onCoreReady: async () => {
                if (!this.current(before)) return;
                // A concurrent ready() probe can start the initial apply first.
                // status() then returns a stale sentinel, not an actual outage.
                const probe = state.read();
                const status = await actions.status();
                if (this.current(probe, true)) state.status(status);
            },
            onServiceFallback: async () => {
                if (!this.current(before)) return;
                state.localFallback();
                await actions.start();
            }
        });
        if (result.processHandle && this.current(before)) state.process(result.processHandle);
    }
    async status() {
        const { state, transport, statuses } = this.dependencies;
        const before = state.read();
        if (this.closed || before.stopping) return statuses.disconnected;
        const result = await transport.create().getStatus(transport.api());
        if (!this.current(before, true)) return statuses.disconnected;
        state.mixedPort(result.mixedPort ?? -1);
        return result.connected ? statuses.connected : statuses.disconnected;
    }
    /** @param {() => boolean} [wakeCurrent] */
    async ready(wakeCurrent) {
        const { time, actions, statuses, state, transport } = this.dependencies;
        const before = state.read();
        const current = () => this.current(before, !!wakeCurrent) && (!wakeCurrent || wakeCurrent());
        const changingMode = () => wakeCurrent && state.read().proxyOperation === "mode";
        const deadline = time.now() + (time.readinessTimeout ?? 30000);
        while (current() && time.now() < deadline) {
            // Starting a profile apply would retire a mode PATCH or its pending
            // preference write. Let the user's operation finish, then probe afresh.
            if (changingMode()) {
                await time.sleep(100);
                continue;
            }
            // Startup publishes the mixed port. A wake probe is read-only, even if
            // an old controller responds after the user switched profiles.
            const connected = wakeCurrent
                ? (
                      await transport
                          .create()
                          .getStatus(transport.api())
                          .catch(() => null)
                  )?.connected
                : (await actions.status()) === statuses.connected;
            if (!current()) return false;
            if (connected && !changingMode()) return true;
            await time.sleep(100);
        }
        // Normal status polling must take over even while the window is hidden.
        if (wakeCurrent && current() && !changingMode()) state.status(statuses.disconnected);
        return false;
    }
    dispose() {
        if (this.closed) return;
        this.closed = true;
        this.dependencies.state.restarting(false);
    }
}
module.exports = { HomeCoreRunController };
