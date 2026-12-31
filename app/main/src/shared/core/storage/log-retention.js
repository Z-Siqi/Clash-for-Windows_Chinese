// @ts-check
"use strict";

const DEFAULT_LOG_RETENTION_DAYS = 7;

// The settings field supplies text, while YAML normally supplies a number.
// Never truncate a fraction or treat an empty field as "delete everything".
/** @param {unknown} value */
function parseLogRetentionDays(value) {
    const days = typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
    return typeof days === "number" && Number.isSafeInteger(days) && days > 0 ? days : undefined;
}

/** @param {unknown} value */
function logRetentionDays(value) {
    return parseLogRetentionDays(value) ?? DEFAULT_LOG_RETENTION_DAYS;
}

module.exports = { DEFAULT_LOG_RETENTION_DAYS, parseLogRetentionDays, logRetentionDays };
