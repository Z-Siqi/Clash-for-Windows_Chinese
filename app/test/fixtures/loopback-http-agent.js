"use strict";

const { createNodeHttpAgents } = require("../../main/src/shared/core/network/node-http-agents");

function createLoopbackHttpAgent(t) {
    // Match the shipped runtime's pooled HTTP transport on Node 18 as well.
    // Closing each response connection can race its delivery on Windows.
    const agents = createNodeHttpAgents();
    if (t) t.after(() => agents.dispose());
    return agents.httpAgent;
}

module.exports = { createLoopbackHttpAgent };
