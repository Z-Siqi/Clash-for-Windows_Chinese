// @ts-check
"use strict";

const { createConnectionModel } = require("../../shared/features/connections/connection-model");
const { normalizeConnectionsSnapshot } = require("../../shared/features/clash-core/core-api-compat");
const { ConnectionsWorkerRuntime } = require("./connections-worker-runtime");

const runtime = new ConnectionsWorkerRuntime({
    model: createConnectionModel({ normalizeSnapshot: normalizeConnectionsSnapshot }),
    postMessage: (response) => self.postMessage(response)
});
self.onmessage = (event) => runtime.receive(event);
