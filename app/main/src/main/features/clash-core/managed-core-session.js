// @ts-check
"use strict";

const { sleep: delay } = require("../../../shared/core/time/delay");

const { randomUUID } = require("crypto");
const { performance } = require("perf_hooks");

/**
 * @typedef {{status: number, data?: string}} ServiceResponse
 * @typedef {import("../../core/network/clash-service-api").ManagedServiceStatus} ManagedStatus
 * @typedef {import("../../core/network/clash-service-api").ServiceStartRequest & Required<Pick<import("../../core/network/clash-service-api").ServiceStartRequest, "startId" | "timeout" | "expiresIn">>} ManagedStartRequest
 * @typedef {object} ManagedCoreDependencies
 * @property {{ping(timeout?: number, home?: string): Promise<unknown>, start(request: ManagedStartRequest): Promise<ServiceResponse>,
 * getCoreStatus(options?: {timeout?: number, controllerPort?: number, extended?: boolean}): Promise<ManagedStatus>,
 * stop(request?: {startId?: string}): Promise<{status: number} | undefined>}} serviceApi
 * @property {{getConfig(options: {timeout: number, validateStatus: () => boolean}): Promise<{status: number}>}} clashApi
 * @property {string} binaryPath
 * @property {string} clashPath
 * @property {number} [controllerPort]
 * @property {boolean} silent
 * @property {string[]} [redactValues]
 * @property {() => number} [now]
 * @property {(milliseconds: number) => Promise<unknown>} [sleep]
 * @property {number} [startupBudget]
 * @property {() => string} [createId]
 * @property {() => void} [checkOpen]
 * @property {NodeJS.Platform} [platform]
 * @property {(value: string) => Promise<string>} [normalizeHome]
 * @property {typeof setTimeout} [setTimeoutFn]
 * @property {typeof clearTimeout} [clearTimeoutFn]
 * @typedef {{serviceMode?: boolean, logFile?: string, fallback?: boolean, reason?: string}} ManagedStartResult
 */

class ServiceFailure extends Error {
    /** @param {string} code @param {string} stage */
    constructor(code, stage) {
        super(`Service Mode ${stage} (${code}), retry management`);
        this.code = code;
    }

    /** @param {unknown} error */
    static reason(error) {
        if (typeof error !== "object" || error === null) return "CFW_SERVICE_UNAVAILABLE";
        if (
            "response" in error &&
            typeof error.response === "object" &&
            error.response !== null &&
            "status" in error.response &&
            error.response.status === 403
        )
            return "CFW_SERVICE_AUTH_FAILED";
        if (
            "code" in error &&
            typeof error.code === "string" &&
            ["CFW_SERVICE_CREDENTIALS_MISSING", "CFW_SERVICE_UPDATE_REQUIRED", "CFW_SERVICE_AUTH_FAILED"].includes(
                error.code
            )
        )
            return error.code;
        return "CFW_SERVICE_UNAVAILABLE";
    }

    /** @param {unknown} error */
    static missingLegacyStatus(error) {
        return (
            typeof error === "object" &&
            error !== null &&
            "response" in error &&
            typeof error.response === "object" &&
            error.response !== null &&
            "status" in error.response &&
            error.response.status === 404
        );
    }
}

/** @param {string} code @param {string} stage */
function serviceError(code, stage) {
    return new ServiceFailure(code, stage);
}

// A request timeout retires the HTTP socket, not the privileged launch. Keep
// ownership until the helper has fenced that launch and confirmed its exit.
class ManagedCoreSession {
    #deps;
    #id;
    #sent = false;
    #acknowledged = false;
    #extended = false;
    #statusAvailable = true;
    /** @type {ManagedStatus | undefined} */
    #lastStatus;

    /** @param {ManagedCoreDependencies} dependencies */
    constructor({
        serviceApi,
        clashApi,
        binaryPath,
        clashPath,
        controllerPort,
        silent,
        redactValues,
        now = () => performance.now(),
        sleep = delay,
        startupBudget = 12000,
        createId = randomUUID,
        checkOpen = () => {
            /* Standalone sessions have no application shutdown observer. */
        },
        platform = process.platform,
        setTimeoutFn = setTimeout,
        clearTimeoutFn = clearTimeout,
        normalizeHome = async (value) => value
    }) {
        this.#deps = {
            serviceApi,
            clashApi,
            binaryPath,
            clashPath,
            controllerPort,
            silent,
            redactValues,
            now,
            sleep,
            startupBudget,
            checkOpen,
            platform,
            normalizeHome,
            setTimeoutFn,
            clearTimeoutFn
        };
        this.#id = createId();
    }

    /** @returns {Promise<ManagedStartResult>} */
    async start() {
        const dependencies = this.#deps,
            deadline = dependencies.now() + dependencies.startupBudget;
        /** @param {number} maximum */
        const remaining = (maximum) => Math.max(1, Math.min(maximum, deadline - dependencies.now()));
        /** @type {ServiceResponse | undefined} */
        let response;
        try {
            // No launch has been sent, so missing/auth-invalid helpers are safe
            // local fallbacks. Never infer a managed core from controller 200.
            await this.#bounded(dependencies.serviceApi.ping(remaining(500), dependencies.clashPath), remaining(500));
            try {
                this.#lastStatus = await this.#bounded(
                    dependencies.serviceApi.getCoreStatus({
                        timeout: remaining(500),
                        controllerPort: dependencies.controllerPort,
                        extended: true
                    }),
                    remaining(500)
                );
            } catch (error) {
                // Earlier authenticated POSIX v2 helpers expose no /status.
                // They can still use an acknowledged launch, never timeout recovery.
                if (dependencies.platform === "win32" || !ServiceFailure.missingLegacyStatus(error)) throw error;
                this.#statusAvailable = false;
            }
            this.#extended = this.#lastStatus?.capabilities?.includes("launch-identity-v1") === true;
        } catch (error) {
            return { fallback: true, reason: ServiceFailure.reason(error) };
        }
        if (this.#extended && !(await this.#sameHome(this.#lastStatus?.dataDirectory))) {
            throw serviceError("CFW_SERVICE_IDENTITY_MISMATCH", "helper identity mismatch");
        }
        // An unrelated controller may be occupying our intended port. Do not
        // turn its 200 response into permission to stop or replace its owner.
        try {
            const existing = await this.#bounded(
                dependencies.clashApi.getConfig({
                    timeout: remaining(300),
                    validateStatus: () => true
                }),
                remaining(300)
            );
            if (existing.status === 200)
                throw serviceError("CFW_SERVICE_CONTROLLER_OCCUPIED", "controller already occupied");
        } catch (error) {
            if (error instanceof ServiceFailure && error.code === "CFW_SERVICE_CONTROLLER_OCCUPIED") throw error;
        }
        dependencies.checkOpen();
        try {
            this.#sent = true;
            response = await this.#bounded(
                dependencies.serviceApi.start({
                    path: dependencies.binaryPath,
                    cwd: dependencies.clashPath,
                    silent: dependencies.silent,
                    redactValues: dependencies.redactValues,
                    startId: this.#id,
                    timeout: remaining(4000),
                    expiresIn: Math.max(1, deadline - dependencies.now())
                }),
                remaining(4000)
            );
            this.#acknowledged = response.status === 200;
        } catch (_error) {
            /* Reconcile the authenticated helper until the shared deadline. */
        }

        while (dependencies.now() < deadline) {
            dependencies.checkOpen();
            if (response && response.status !== 200) break;
            try {
                if (!this.#statusAvailable && this.#acknowledged) {
                    const config = await this.#bounded(
                        dependencies.clashApi.getConfig({
                            timeout: remaining(500),
                            validateStatus: () => true
                        }),
                        remaining(500)
                    );
                    if (config.status === 200) return { serviceMode: true, logFile: response?.data || "" };
                }
                const status = await this.#bounded(
                    dependencies.serviceApi.getCoreStatus({
                        timeout: remaining(500),
                        controllerPort: dependencies.controllerPort,
                        extended: true
                    }),
                    remaining(500)
                );
                this.#lastStatus = status;
                const name = dependencies.binaryPath.split(/[\\/]/).pop();
                const matching = status.running === true && status.core === name;
                if (
                    matching &&
                    (this.#extended
                        ? status.startId === this.#id &&
                          (await this.#sameHome(status.dataDirectory)) &&
                          status.controllerOwned === true
                        : this.#acknowledged)
                ) {
                    const config = await this.#bounded(
                        dependencies.clashApi.getConfig({
                            timeout: remaining(500),
                            validateStatus: () => true
                        }),
                        remaining(500)
                    );
                    if (config.status === 200)
                        return { serviceMode: true, logFile: response?.data || status.logFile || "" };
                }
                if (this.#extended && status.startId === this.#id && ["exited", "failed"].includes(status.stage || ""))
                    break;
            } catch (_error) {
                /* A busy helper or controller is not evidence of process exit. */
            }
            await dependencies.sleep(remaining(100));
        }
        await this.stop();
        return { fallback: true, reason: "CFW_SERVICE_START_TIMEOUT" };
    }

    /** @template T @param {Promise<T>} operation @param {number} milliseconds @returns {Promise<T>} */
    #bounded(operation, milliseconds) {
        return new Promise((resolve, reject) => {
            // Credential IO precedes the HTTP socket timeout. Bound the whole
            // operation while leaving any uncertain launch owned for fencing.
            const timer = this.#deps.setTimeoutFn(
                () => reject(serviceError("CFW_SERVICE_REQUEST_TIMEOUT", "request timed out")),
                milliseconds
            );
            operation.then(
                (value) => {
                    this.#deps.clearTimeoutFn(timer);
                    resolve(value);
                },
                (error) => {
                    this.#deps.clearTimeoutFn(timer);
                    reject(error);
                }
            );
        });
    }

    /** @param {unknown} value */
    async #sameHome(value) {
        const dependencies = this.#deps;
        if (typeof value !== "string") return false;
        try {
            const [actual, expected] = await Promise.all([
                dependencies.normalizeHome(value),
                dependencies.normalizeHome(dependencies.clashPath)
            ]);
            return dependencies.platform === "win32"
                ? actual.toLowerCase() === expected.toLowerCase()
                : actual === expected;
        } catch (_error) {
            return false;
        }
    }

    /** @param {string} [fixedFile] Older helpers keep one file for the whole launch. */
    async currentLogFile(fixedFile) {
        if (!this.#extended || !this.#sent) return fixedFile;
        const status = await this.#bounded(
            this.#deps.serviceApi.getCoreStatus({ timeout: 1000, extended: true }),
            1000
        );
        if (status.startId === this.#id && (await this.#sameHome(status.dataDirectory))) return status.logFile;
    }

    async stop() {
        if (!this.#sent) return;
        // An old helper cannot fence a launch by ID. A timed-out request
        // may still be queued, and a matching core can belong to another
        // caller. Retain ownership until an operator resolves the helper.
        if (!this.#extended && !this.#acknowledged)
            throw serviceError("CFW_SERVICE_STOP_UNCONFIRMED", "start unconfirmed");
        const dependencies = this.#deps;
        try {
            const response = await this.#bounded(
                dependencies.serviceApi.stop(this.#extended ? { startId: this.#id } : undefined),
                2500
            );
            if (response && response.status !== 200) throw Error("stop rejected");
            if (!this.#statusAvailable && this.#acknowledged) {
                this.#sent = false;
                return;
            }
            const status = await this.#bounded(
                dependencies.serviceApi.getCoreStatus({ timeout: 1000, extended: true }),
                1000
            );
            if (status.running !== false || (this.#extended && status.startId !== this.#id))
                throw Error("stop unconfirmed");
            this.#sent = false;
        } catch (_error) {
            throw serviceError("CFW_SERVICE_STOP_UNCONFIRMED", "stop unconfirmed");
        }
    }
}

module.exports = { ManagedCoreSession, ServiceFailure, serviceError };
