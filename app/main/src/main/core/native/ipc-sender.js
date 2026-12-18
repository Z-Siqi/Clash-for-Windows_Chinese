// @ts-check
"use strict";

const { assertIpcMessage } = require("../../../shared/core/ipc/contracts");

/**
 * @typedef {{send(channel: string, ...args: unknown[]): unknown}} RendererTarget
 */

/**
 * @param {RendererTarget | null | undefined} target
 * @param {import("../../../shared/core/ipc/contracts").IpcChannel} channel
 * @param {...unknown} args
 */
function sendToRenderer(target, channel, ...args) {
    if (!target) return;
    assertIpcMessage(channel, "event", args);
    return target.send(channel, ...args);
}

module.exports = { sendToRenderer };
