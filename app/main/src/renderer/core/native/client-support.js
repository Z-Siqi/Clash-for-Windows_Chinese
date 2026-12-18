// @ts-check
"use strict";

class ClientSupport {
    /** @param {unknown} value @returns {Record<string, unknown>} */
    static responseRecord(value) {
        if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid native response");
        return /** @type {Record<string, unknown>} */ (value);
    }

    /** @param {unknown} value @param {string} fallback */
    static unwrapResponse(value, fallback) {
        const result = ClientSupport.responseRecord(value);
        if (result.ok !== true)
            throw Object.assign(new Error(typeof result.error === "string" ? result.error : fallback), {
                code: typeof result.code === "string" ? result.code : undefined
            });
        return result.value;
    }

    /** @template {object} Client @param {Client} client @param {(keyof Client)[]} methods */
    static bindClientMethods(client, methods) {
        for (const method of methods) {
            const callback = client[method];
            if (typeof callback !== "function") throw new TypeError("Client method is not callable");
            Object.defineProperty(client, method, {
                value: callback.bind(client),
                enumerable: true,
                configurable: true,
                writable: true
            });
        }
    }
}
const { responseRecord, unwrapResponse, bindClientMethods } = ClientSupport;
module.exports = { ClientSupport, responseRecord, unwrapResponse, bindClientMethods };
