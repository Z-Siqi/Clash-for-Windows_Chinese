// @ts-check
"use strict";
const { parsePort } = require("../../../shared/core/network/tcp-port");

/** Distinguishes automatic PAC port selection from invalid explicit intent. */
class PacPortPolicy {
    /** @param {unknown} value */
    evaluate(value) {
        const automatic = value == null || String(value).trim() === "",
            port = parsePort(value);
        return { port, invalid: !automatic && port === null };
    }
}
/** @param {unknown} value */
function pacPortPolicy(value) {
    return new PacPortPolicy().evaluate(value);
}
module.exports = { pacPortPolicy, PacPortPolicy };
