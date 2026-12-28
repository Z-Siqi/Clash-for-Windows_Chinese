// @ts-check
"use strict";

const { sleep: delay } = require("../../../shared/core/time/delay");
const { applicationConsole } = require("../../core/native/application-console");

const { resolveCoreBinaryPath } = require("../../../shared/core/clash-core/core-selection");
const { LocalCoreProcess } = require("./local-core-process");
const { createDailyCoreLog } = require("./daily-core-log");
const { ManagedCoreSession } = require("./managed-core-session");

/**
 * @typedef {"silent" | "error" | "warning" | "info" | "debug"} LogLevel
 * @typedef {{coreType?: "clash" | "mihomo", clashPath: string, logLevel?: LogLevel, isLocalMode?: boolean, lightweightMode?: boolean}} CoreStartRequest
 * @typedef {(type: "ready" | "log", value?: string) => void} PublishCoreEvent
 * @typedef {{clashPath: string, logs: string, binaryPath: string, logLevel: LogLevel, serviceMode: boolean,
 * publish: PublishCoreEvent, active: boolean, identity: Readonly<{binaryPath: string, serviceMode: boolean}>,
 * local?: LocalCoreProcess, managed?: ManagedCoreSession, stopping?: boolean}} CoreRun
 * @typedef {object} CoreLifecycleDependencies
 * @property {import("./local-core-process").LocalCoreDependencies["childProcess"]} childProcess
 * @property {Pick<typeof import("node:fs"), "promises" | "createWriteStream" | "readdir" | "unlink">} fs
 * @property {typeof import("node:path")} path
 * @property {import("./managed-core-session").ManagedCoreDependencies["serviceApi"]} serviceApi
 * @property {{getConfig(options: {validateStatus: () => boolean, timeout: number}): Promise<{status: number, data?: {"mixed-port"?: number}}>}} clashApi
 * @property {string[]} allowedHomes
 * @property {string} filesPath
 * @property {NodeJS.Platform} platform
 * @property {NodeJS.Architecture} arch
 * @property {() => unknown[]} [getSensitiveValues]
 * @property {() => number | undefined} [getControllerPort]
 * @property {() => number} [now]
 * @property {() => Date} [logDate]
 * @property {number} [startupBudget]
 * @property {() => string} [createId]
 * @property {{error(message: string): void, info(message: string): void}} [logger]
 * @property {number} [stopTimeout]
 * @property {(milliseconds: number) => Promise<unknown>} [sleep]
 */

class ClashCoreLifecycle {
    #deps;
    /** @type {Promise<unknown>} */
    #queue = Promise.resolve();
    /** @type {Promise<void> | undefined} */
    #shutdown;
    #preserveService = false;
    /** @type {CoreRun | undefined} */
    #current;
    #logFile = "";
    #serviceState = { managed: false, local: false, reason: "" };

    /** @param {CoreLifecycleDependencies} dependencies */
    constructor({
        childProcess,
        fs,
        path,
        serviceApi,
        clashApi,
        allowedHomes,
        filesPath,
        platform,
        arch,
        getSensitiveValues = () => [],
        getControllerPort = () => undefined,
        logger = applicationConsole,
        stopTimeout = 2500,
        now,
        logDate = () => new Date(),
        startupBudget = 12000,
        createId,
        sleep = delay
    }) {
        this.#deps = {
            childProcess,
            fs,
            path,
            serviceApi,
            clashApi,
            allowedHomes,
            filesPath,
            platform,
            arch,
            getSensitiveValues,
            getControllerPort,
            logger,
            stopTimeout,
            sleep,
            now,
            logDate,
            startupBudget,
            createId
        };
    }

    getLogFile() {
        return this.#logFile;
    }
    async currentLogFile() {
        const run = this.#current;
        if (run?.managed && run.active && !run.stopping && run.logLevel !== "silent") {
            try {
                const latest = await run.managed.currentLogFile();
                if (latest && latest !== this.#logFile) {
                    const file = await this.#validateLogFile(run.logs, latest);
                    if (this.#current === run && !run.stopping) this.#logFile = file;
                }
            } catch (_unavailable) {
                // A busy helper must not prevent reading the last confirmed log.
            }
        }
        return this.#logFile;
    }
    getServiceState() {
        return { ...this.#serviceState };
    }

    getActiveCore() {
        const run = this.#current;
        return run?.active && (run.serviceMode || run.local?.running) ? run.identity : null;
    }

    async getStatus(timeout = 1000) {
        try {
            const response = await this.#deps.clashApi.getConfig({ validateStatus: () => true, timeout });
            const hasMixedPort = response.data && Object.hasOwn(response.data, "mixed-port");
            return { connected: response.status === 200, mixedPort: hasMixedPort ? response.data?.["mixed-port"] : -1 };
        } catch (_error) {
            return { connected: false, mixedPort: -1 };
        }
    }

    /** @param {CoreStartRequest} request @param {PublishCoreEvent} [publish] */
    start(
        request,
        publish = () => {
            /* Headless lifecycle callers do not subscribe to progress events. */
        }
    ) {
        return this.#enqueue(async () => {
            this.#requireOpen();
            const options = await this.#resolveStart(request);
            if (request.lightweightMode === true && (await this.getStatus()).connected) {
                return { processHandle: null, skipped: true };
            }
            this.#requireOpen();
            await this.#stopOwned();
            this.#requireOpen();
            this.#deleteExpiredLogs(options.logs);
            const serviceMode = request.isLocalMode !== true;
            const run = {
                ...options,
                serviceMode,
                publish,
                active: false,
                identity: Object.freeze({ binaryPath: options.binaryPath, serviceMode })
            };
            this.#current = run;
            this.#logFile = "";
            return serviceMode ? this.#startService(run) : this.#startLocal(run);
        });
    }

    stop({ lightweightMode = false } = {}) {
        return this.#enqueue(async () => {
            this.#requireOpen();
            const serviceOwned = this.#current?.serviceMode;
            await this.#stopOwned({ preserveService: lightweightMode === true });
            if (!serviceOwned && lightweightMode !== true) {
                // A desktop reopened after lightweight close may have no launch
                // history. Preserve the explicit Stop action for that service.
                await this.#deps.serviceApi.stop().catch(() => {
                    /* Stop is idempotent when no helper is running; the next start probes readiness. */
                });
            }
            return null;
        });
    }

    shutdown({ preserveService = false } = {}) {
        if (!this.#shutdown) {
            this.#preserveService = preserveService;
            this.#shutdown = this.#enqueue(() => this.#stopOwned({ preserveService }));
        }
        return this.#shutdown;
    }

    /** @template T @param {() => T | PromiseLike<T>} operation @returns {Promise<T>} */
    #enqueue(operation) {
        const task = this.#queue.then(operation);
        this.#queue = task.catch(() => {
            /* The returned task still rejects; this tail only keeps the serialized queue usable. */
        });
        return task;
    }

    #requireOpen() {
        if (this.#shutdown) throw new Error("The core lifecycle is shutting down");
    }

    async #stopOwned({ preserveService = false } = {}) {
        const run = this.#current;
        if (!run || (run.serviceMode && preserveService)) return;
        run.stopping = true;
        if (run.serviceMode) {
            try {
                await run.managed?.stop();
            } catch (error) {
                this.#serviceState = {
                    managed: false,
                    local: false,
                    reason:
                        error instanceof Error && "code" in error ? String(error.code) : "CFW_SERVICE_STOP_UNCONFIRMED"
                };
                throw error;
            }
        } else {
            await run.local?.stop(this.#deps.stopTimeout);
        }
        this.#forget(run);
    }

    /** @param {CoreRun} run */
    #forget(run) {
        if (this.#current === run) {
            this.#current = undefined;
            this.#serviceState = { ...this.#serviceState, managed: false, local: false };
        }
    }

    /** @param {CoreRun} run @param {"ready" | "log"} type @param {string} [value] */
    #publish(run, type, value) {
        if (this.#current !== run || this.#shutdown || run.stopping) return;
        run.publish(type, value);
    }

    /** @param {CoreRun} run */
    async #startLocal(run) {
        const { childProcess, path, fs, logger } = this.#deps;
        try {
            run.local = new LocalCoreProcess({
                childProcess,
                path,
                clashPath: run.clashPath,
                binaryPath: run.binaryPath,
                logger,
                onReady: () => this.#publish(run, "ready"),
                onClosed: () => this.#forget(run)
            });
            if (run.logLevel !== "silent") {
                const fileStream = await createDailyCoreLog({
                    now: this.#deps.logDate,
                    open: async (name) => {
                        const file = await this.#validateLogFile(run.logs, path.join(run.logs, name));
                        const output = fs.createWriteStream(file, { flags: "a", mode: 0o600 });
                        if (this.#current === run) {
                            if (this.#logFile) this.#deleteExpiredLogs(run.logs);
                            this.#logFile = file;
                            this.#publish(run, "log", file);
                        }
                        return output;
                    }
                });
                run.local.captureLogs(
                    fileStream,
                    () => {
                        if (this.#current === run) this.#logFile = "";
                        logger.error("Core log file is unavailable");
                    },
                    this.#deps.getSensitiveValues()
                );
            }
            await run.local.spawned;
            this.#requireOpen();
            run.active = true;
            this.#serviceState = { ...this.#serviceState, managed: false, local: true };
            return { processHandle: { pid: run.local.pid }, serviceMode: false };
        } catch (error) {
            if (run.local) await this.#stopOwned();
            else this.#forget(run);
            throw error;
        }
    }

    /** @param {CoreRun} run */
    async #startService(run) {
        const { serviceApi, clashApi, getSensitiveValues, getControllerPort, sleep, now, startupBudget, createId } =
            this.#deps;
        run.managed = new ManagedCoreSession({
            serviceApi,
            clashApi,
            binaryPath: run.binaryPath,
            clashPath: run.clashPath,
            controllerPort: getControllerPort(),
            silent: run.logLevel === "silent",
            redactValues: getSensitiveValues().filter(
                /** @returns {value is string} */ (value) => typeof value === "string" && value.length > 0
            ),
            sleep,
            now,
            startupBudget,
            createId,
            platform: this.#deps.platform,
            normalizeHome: (value) => this.#deps.fs.promises.realpath(value),
            checkOpen: () => {
                if (!this.#preserveService) this.#requireOpen();
            }
        });
        try {
            const result = await run.managed.start();
            this.#serviceState = { managed: result.serviceMode === true, local: false, reason: result.reason || "" };
            if (result.fallback) {
                this.#forget(run);
                return { processHandle: null, fallback: true, reason: result.reason };
            }
            if (result.logFile) {
                this.#logFile = await this.#validateLogFile(run.logs, result.logFile);
                this.#publish(run, "log", this.#logFile);
            }
            run.active = true;
            this.#publish(run, "ready");
            return { processHandle: null, serviceMode: true };
        } catch (error) {
            this.#serviceState = {
                managed: false,
                local: false,
                reason: error instanceof Error && "code" in error ? String(error.code) : "CFW_SERVICE_START_UNCONFIRMED"
            };
            await this.#stopOwned();
            throw error;
        }
    }

    /** @param {CoreStartRequest} request */
    async #resolveStart({ coreType, clashPath: requestedPath, logLevel = "info" }) {
        const { platform, arch, filesPath, path, fs, allowedHomes } = this.#deps;
        if (!["clash", "mihomo", undefined].includes(coreType)) throw new Error("Unsupported core selection");
        if (!["silent", "error", "warning", "info", "debug"].includes(logLevel))
            throw new Error("Unsupported core log level");
        if (
            typeof requestedPath !== "string" ||
            !allowedHomes.some((home) => this.#samePath(home, path.resolve(requestedPath)))
        ) {
            throw new Error("Core data directory is outside the application homes");
        }
        const clashPath = await fs.promises.realpath(requestedPath);
        const logs = await fs.promises.realpath(path.join(clashPath, "logs"));
        if (!this.#samePath(path.dirname(logs), clashPath)) throw new Error("Core logs directory escapes its home");
        return {
            clashPath,
            logs,
            logLevel,
            binaryPath: resolveCoreBinaryPath({ path, filesPath, platform, arch, coreType })
        };
    }

    /** @param {string} logs @param {unknown} file @returns {Promise<string>} */
    async #validateLogFile(logs, file) {
        const { fs, path } = this.#deps;
        if (typeof file !== "string" || !this.#samePath(path.dirname(path.resolve(file)), logs)) {
            throw new Error("Core log file escapes its data directory");
        }
        try {
            const resolved = await fs.promises.realpath(file);
            if (!this.#samePath(path.dirname(resolved), logs)) throw Error("Core log file escapes its data directory");
        } catch (error) {
            if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
        }
        return file;
    }

    /** @param {string} first @param {string} second */
    #samePath(first, second) {
        return this.#deps.platform === "win32" ? first.toLowerCase() === second.toLowerCase() : first === second;
    }

    /** @param {string} logs */
    #deleteExpiredLogs(logs) {
        const { fs, path } = this.#deps;
        fs.readdir(logs, (error, files) => {
            if (error) return;
            for (const file of files) {
                // Service helpers append a unique suffix to avoid log collisions.
                const match = /^(\d{4})-(\d{2})-(\d{2})-(\d{2})(\d{2})(\d{2})(?:-[a-fA-F0-9-]{1,64})?\.log$/.exec(file);
                if (!match) continue;
                const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
                const timestamp = new Date(year, month - 1, day, hour, minute, second).getTime();
                if (Date.now() - timestamp > 7 * 24 * 60 * 60 * 1000)
                    fs.unlink(path.join(logs, file), () => {
                        /* Expired-log cleanup is best effort and must not interrupt core startup. */
                    });
            }
        });
    }
}

module.exports = { ClashCoreLifecycle };
