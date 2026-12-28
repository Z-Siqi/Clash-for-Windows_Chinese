// @ts-check
"use strict";

const MIN_PORT = 1;
const MAX_PORT = 65535;

/** @param {unknown} value @returns {number | null} */
function parsePort(value) {
    const text = String(value == null ? "" : value).trim();
    if (!/^\d+$/.test(text)) return null;
    const port = Number(text);
    return Number.isSafeInteger(port) && port >= MIN_PORT && port <= MAX_PORT ? port : null;
}

// A legacy configuration may omit mixed-port or explicitly disable it.
// Neither condition is a valid port to enter in the UI.
/** @param {unknown} value @returns {number | "missing" | null} */
function storedMixedPort(value) {
    if (value === undefined) return "missing";
    if (value === 0 || value === "0") return 0;
    return typeof value === "number" || typeof value === "string" ? parsePort(value) : null;
}

module.exports = { MIN_PORT, MAX_PORT, parsePort, storedMixedPort };
