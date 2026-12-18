// @ts-check
"use strict";

const { GeoipRuntime } = require("../../main/src/main/features/clash-core/geoip-runtime");
const { createNodeHttpAgents } = require("../../main/src/shared/core/network/node-http-agents");
const { ClashClientRegistry } = require("../../main/src/main/core/network/clash-client-registry");

/** @param {ConstructorParameters<typeof GeoipRuntime>[0]} dependencies @param {ConstructorParameters<typeof ClashClientRegistry>[0]} registryDependencies */
function verifyNetworkContracts(dependencies, registryDependencies) {
    const runtime = new GeoipRuntime(dependencies);
    runtime.update({ home: "/temporary", url: "https://fixture.invalid" });
    // @ts-expect-error GeoIP data directories are explicit strings.
    runtime.update({ home: 42 });
    // @ts-expect-error License tokens are never numbers.
    runtime.update({ home: "/temporary", token: 42 });
    // @ts-expect-error The downloader must provide an HTTP get operation.
    new GeoipRuntime({ ...dependencies, axios: {} });
    const agents = createNodeHttpAgents();
    // @ts-expect-error Callers cannot replace the scope's owned agent handles.
    agents.httpAgent = agents.httpsAgent;
    const registry = new ClashClientRegistry(registryDependencies);
    // @ts-expect-error Controller ports cannot be textual preferences.
    registry.update({ port: "9090" });
    // @ts-expect-error Controller clients require the Axios create contract.
    new ClashClientRegistry({ axios: {} });
}

module.exports = { verifyNetworkContracts };
