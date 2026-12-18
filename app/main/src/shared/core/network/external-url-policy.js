// @ts-check
"use strict";

class ExternalUrlPolicy {
    /** @param {{allowLoopbackHttp?:boolean,allowHttp?:boolean}} [options] */
    constructor({ allowLoopbackHttp = false, allowHttp = false } = {}) {
        this.allowLoopbackHttp = allowLoopbackHttp;
        this.allowHttp = allowHttp;
    }
    /** @param {unknown} value */
    normalize(value) {
        let parsed;
        try {
            parsed = new URL(String(value));
        } catch (_error) {
            return null;
        }
        if (parsed.protocol === "https:") return parsed.toString();
        if (parsed.protocol === "http:" && this.allowHttp === true) return parsed.toString();
        if (
            this.allowLoopbackHttp &&
            parsed.protocol === "http:" &&
            ["127.0.0.1", "[::1]", "localhost"].includes(parsed.hostname)
        ) {
            return parsed.toString();
        }
        return null;
    }
}
/** @param {unknown} value @param {ConstructorParameters<typeof ExternalUrlPolicy>[0]} [options] */
function normalizeExternalUrl(value, options) {
    return new ExternalUrlPolicy(options).normalize(value);
}
module.exports = { ExternalUrlPolicy, normalizeExternalUrl };
