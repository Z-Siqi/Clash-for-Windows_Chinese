// @ts-check
"use strict";

const { MIN_PORT, MAX_PORT, parsePort } = require("../../../shared/core/network/tcp-port");
// Remote HTTP navigation is rejected by the main-process URL policy.
const DASHBOARD_ORIGIN = "https://yacd.haishan.me/";

/** @param {{controllerPort:unknown}} options */
function buildDashboardUrl({ controllerPort }) {
    const port = parsePort(controllerPort);
    if (port === null) throw new RangeError("Controller port must be between 1 and 65535");
    // Both query parameters and fragments can be read by the external page.
    return DASHBOARD_ORIGIN;
}

/** @param {import("./general-page-types").GeneralLabels} labels @param {string} key */
function readLabel(labels, key) {
    const method = Reflect.get(labels, key);
    return typeof method === "function" ? Reflect.apply(method, labels, []) : key;
}
module.exports = { readLabel, MIN_PORT, MAX_PORT, parsePort, buildDashboardUrl };
