// @ts-check
"use strict";

const SERVICE_BASE_URL = "http://127.0.0.1:53000";

/**
 * @typedef {{status: number, headers?: Record<string, unknown>, data?: unknown}} ServiceHttpResponse
 * @typedef {{timeout?: number, proxy: false, headers?: Record<string, string>, validateStatus?: () => boolean}} ServiceHttpOptions
 * @typedef {{get(url: string, options: ServiceHttpOptions): Promise<ServiceHttpResponse>, post(url: string, body: unknown, options: ServiceHttpOptions): Promise<ServiceHttpResponse>}} ServiceTransport
 * @typedef {{client: ServiceTransport, getCredentials: (home?: string) => import("./service-credentials").ServiceCredentials | Promise<import("./service-credentials").ServiceCredentials>}} ClashServiceDependencies
 * @typedef {{path: string, cwd: string, silent: boolean, redactValues?: string[], startId?: string, timeout?: number, expiresIn?: number}} ServiceStartRequest
 * @typedef {{running: boolean, core?: string | null, startId?: string | null, capabilities?: string[], dataDirectory?: string,
 * controllerOwned?: boolean, stage?: string, logFile?: string, pid?: number | null}} ManagedServiceStatus
 */
class ServiceApiError extends Error {
    /** @param {string} message @param {string} code */
    constructor(message, code) {
        super(message);
        this.code = code;
    }
}

class ClashServiceApi {
    #client;
    #getCredentials;
    /** @type {string | undefined} */
    #activeHome;
    /** @param {ClashServiceDependencies} dependencies */
    constructor({ client, getCredentials }) {
        this.#client = client;
        this.#getCredentials = getCredentials;
    }
    /** @param {{timeout?: number, validateStatus?: () => boolean}} extra @param {string} [home]
     * @returns {Promise<ServiceHttpOptions & {headers: Record<string, string>}>} */
    async #options(extra = {}, home = this.#activeHome) {
        let credentials;
        try {
            credentials = await this.#getCredentials?.(home);
        } catch (_error) {
            /* Credential file contents and parser errors never cross the service boundary. */
        }
        if (!credentials || !/^[a-f0-9]{64}$/.test(credentials.token)) {
            throw new ServiceApiError("Service credentials are unavailable", "CFW_SERVICE_CREDENTIALS_MISSING");
        }
        this.#activeHome = credentials.dataDirectory;
        return { ...extra, proxy: false, headers: { Authorization: `Bearer ${credentials.token}` } };
    }
    /** @param {number} [timeout] @param {string} [home] */
    async ping(timeout = 500, home) {
        const response = await this.#request(async () =>
            this.#client.get(`${SERVICE_BASE_URL}/ping`, await this.#options({ timeout }, home))
        );
        // Legacy unauthenticated helpers also answer ping. Their success
        // must not select Service Mode with an incompatible start schema.
        if (response.headers?.["x-cfw-service-protocol"] !== "2") {
            throw new ServiceApiError("Service Mode helper requires an update", "CFW_SERVICE_UPDATE_REQUIRED");
        }
        return this.#successful(response);
    }
    /** @param {ServiceStartRequest} payload */
    async start(payload) {
        const expiresAt = Date.now() + Math.ceil(payload.expiresIn || 12000);
        const core = String(payload.path).split(/[\\/]/).pop();
        const body = { core, silent: payload.silent === true };
        const requestOptions = await this.#options(
            { validateStatus: () => true, timeout: payload.timeout || 4000 },
            payload.cwd
        );
        if (payload.startId) {
            requestOptions.headers["X-CFW-Start-ID"] = payload.startId;
            requestOptions.headers["X-CFW-Start-Expires"] = String(expiresAt);
        }
        if (payload.redactValues?.length) {
            // Older helpers ignore extension headers but reject unknown JSON
            // fields. No extra probe may block their ordinary startup.
            const values = Buffer.from(JSON.stringify(payload.redactValues), "utf8").toString("base64");
            if (
                values.length <= 8192 &&
                payload.redactValues.length <= 32 &&
                payload.redactValues.every(
                    (value) => typeof value === "string" && value.length > 0 && value.length <= 4096
                )
            )
                requestOptions.headers["X-CFW-Log-Redactions"] = values;
            else body.silent = true; // Never exceed helper header limits or persist unfiltered output.
        }
        const response = this.#verified(
            await this.#request(async () => this.#client.post(`${SERVICE_BASE_URL}/start`, body, requestOptions))
        );
        if (response.data !== undefined && typeof response.data !== "string") throw this.#invalidStatus();
        return { ...response, data: response.data };
    }
    /** @param {{timeout?: number, controllerPort?: number, extended?: boolean}} [options] */
    async getCoreStatus({ timeout = 1000, controllerPort, extended = false } = {}) {
        const requestOptions = await this.#options({ timeout });
        if (extended) requestOptions.headers["X-CFW-Identity"] = "launch-identity-v1";
        if (
            typeof controllerPort === "number" &&
            Number.isInteger(controllerPort) &&
            controllerPort > 0 &&
            controllerPort <= 65535
        )
            requestOptions.headers["X-CFW-Controller-Port"] = String(controllerPort);
        const response = await this.#request(async () =>
            this.#client.get(`${SERVICE_BASE_URL}/status`, requestOptions)
        );
        return this.#parseStatus(this.#successful(this.#verified(response)).data);
    }
    /** @param {{startId?: string}} [request] */
    async stop({ startId } = {}) {
        const requestOptions = await this.#options({ timeout: 2500 });
        if (startId) requestOptions.headers["X-CFW-Start-ID"] = startId;
        return this.#verified(
            await this.#request(async () => this.#client.post(`${SERVICE_BASE_URL}/stop`, null, requestOptions))
        );
    }
    async shutdown() {
        return this.#request(async () =>
            this.#client.post(`${SERVICE_BASE_URL}/shutdown`, null, await this.#options({ timeout: 2500 }))
        );
    }
    async shutdownLegacy() {
        // Migration only: never start an old helper or send it credentials.
        // New authenticated helpers reject this probe and cannot enter the
        // legacy GET shutdown path.
        const probe = await this.#request(async () =>
            this.#client.get(`${SERVICE_BASE_URL}/ping`, {
                proxy: false,
                timeout: 500,
                validateStatus: () => true
            })
        );
        if (probe.status !== 200 || probe.headers?.["x-cfw-service-protocol"]) return false;
        const response = await this.#request(async () =>
            this.#client.get(`${SERVICE_BASE_URL}/shutdown`, { proxy: false, timeout: 2500 })
        );
        return response.status === 200;
    }
    /** @param {string} binaryPath @param {string[]} args */
    async systemProxy(binaryPath, args) {
        return this.#request(async () =>
            this.#client.post(
                `${SERVICE_BASE_URL}/system-proxy`,
                { args },
                await this.#options({
                    validateStatus: () => true,
                    timeout: 16000
                })
            )
        );
    }
    /** @param {() => Promise<ServiceHttpResponse>} operation */
    async #request(operation) {
        try {
            return await operation();
        } catch (error) {
            if (error instanceof ServiceApiError) throw error;
            let status, transportCode;
            if (typeof error === "object" && error !== null) {
                if ("code" in error && typeof error.code === "string") transportCode = error.code;
                if (
                    "response" in error &&
                    typeof error.response === "object" &&
                    error.response !== null &&
                    "status" in error.response &&
                    typeof error.response.status === "number"
                )
                    status = error.response.status;
            }
            // Transport errors contain credential-bearing headers and redaction
            // metadata. Only the safe category and HTTP status leave this owner.
            const code =
                status === 401 || status === 403
                    ? "CFW_SERVICE_AUTH_FAILED"
                    : transportCode === "ECONNABORTED" || transportCode === "ETIMEDOUT"
                      ? "CFW_SERVICE_REQUEST_TIMEOUT"
                      : transportCode === "ECONNRESET"
                        ? "ECONNRESET"
                        : "CFW_SERVICE_UNAVAILABLE";
            const failure = new ServiceApiError("Service Mode request failed", code);
            throw status === undefined ? failure : Object.assign(failure, { response: { status } });
        }
    }

    #invalidStatus() {
        return new ServiceApiError("Invalid Service Mode status response", "CFW_SERVICE_UPDATE_REQUIRED");
    }

    /** @param {unknown} data @returns {ManagedServiceStatus} */
    #parseStatus(data) {
        if (typeof data !== "object" || data === null) throw this.#invalidStatus();
        const status = /** @type {Record<string, unknown>} */ (data);
        if (typeof status.running !== "boolean") throw this.#invalidStatus();
        if (status.core !== undefined && status.core !== null && typeof status.core !== "string")
            throw this.#invalidStatus();
        for (const key of ["dataDirectory", "stage", "logFile"]) {
            if (status[key] !== undefined && typeof status[key] !== "string") throw this.#invalidStatus();
        }
        if (status.startId !== undefined && status.startId !== null && typeof status.startId !== "string")
            throw this.#invalidStatus();
        if (
            status.pid !== undefined &&
            status.pid !== null &&
            (typeof status.pid !== "number" || !Number.isInteger(status.pid) || status.pid < 1)
        )
            throw this.#invalidStatus();
        if (status.controllerOwned !== undefined && typeof status.controllerOwned !== "boolean")
            throw this.#invalidStatus();
        if (
            status.capabilities !== undefined &&
            (!Array.isArray(status.capabilities) || !status.capabilities.every((value) => typeof value === "string"))
        )
            throw this.#invalidStatus();
        return /** @type {ManagedServiceStatus} */ (data);
    }

    /** @param {ServiceHttpResponse} response */
    #successful(response) {
        if (response.status !== 200)
            throw Object.assign(
                new ServiceApiError(
                    "Service Mode helper is unavailable",
                    response.status === 403 ? "CFW_SERVICE_AUTH_FAILED" : "CFW_SERVICE_UNAVAILABLE"
                ),
                { response: { status: response.status } }
            );
        return response;
    }

    /** @param {ServiceHttpResponse} response */
    #verified(response) {
        if (response.headers?.["x-cfw-service-protocol"] !== "2") {
            throw new ServiceApiError("Unverified Service Mode helper", "CFW_SERVICE_UPDATE_REQUIRED");
        }
        return response;
    }
}

/** @param {ClashServiceDependencies} deps */
function createClashServiceApi(deps) {
    return new ClashServiceApi(deps);
}

module.exports = { SERVICE_BASE_URL, ClashServiceApi, createClashServiceApi };
