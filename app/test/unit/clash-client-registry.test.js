"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const axios = require("../../main/node_modules/axios/dist/node/axios.cjs");
const { ClashClientRegistry } = require("../../main/src/main/core/network/clash-client-registry");
const { createNodeHttpAgents } = require("../../main/src/shared/core/network/node-http-agents");

test("controller registry reuses its owned pool and retires only the replaced connection", async (context) => {
    const requests = [];
    let connections = 0;
    const server = http.createServer((request, response) => {
        requests.push({ method: request.method, authorization: request.headers.authorization });
        request.resume();
        request.once("end", () => response.end("complete"));
    });
    server.on("connection", () => {
        connections++;
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    context.after(
        () =>
            new Promise((resolve) => {
                server.close(resolve);
                server.closeAllConnections();
            })
    );
    const scopes = [];
    const registry = new ClashClientRegistry({
        axios,
        createAgents() {
            const scope = createNodeHttpAgents();
            scopes.push(scope);
            return scope;
        }
    });
    context.after(() => registry.dispose());
    const port = server.address().port;
    registry.update({ port, secret: "fixture-first" });
    const first = registry.getClient();
    assert.equal((await first.get("/version")).data, "complete");
    registry.update({ port, secret: "fixture-first" });
    assert.equal(registry.getClient(), first);
    assert.equal(scopes.length, 1);
    assert.equal((await first.post("/config", {})).data, "complete");
    assert.equal(connections, 1);
    const socket = Object.values(scopes[0].httpAgent.freeSockets).flat()[0];
    const closed = once(socket, "close");
    registry.update({ port, secret: "fixture-second" });
    await closed;
    assert.equal(socket.destroyed, true);
    assert.equal((await registry.getClient().get("/version")).data, "complete");
    assert.equal(connections, 2);
    assert.deepEqual(requests, [
        { method: "GET", authorization: "Bearer fixture-first" },
        { method: "POST", authorization: "Bearer fixture-first" },
        { method: "GET", authorization: "Bearer fixture-second" }
    ]);
    const info = registry.getConnectionInfo();
    info.secret = "local-copy-only";
    assert.equal(registry.getConnectionInfo().secret, "fixture-second");
    registry.dispose();
    registry.dispose();
    assert.equal(registry.getClient(), null);
    assert.equal(registry.getConnectionInfo(), null);
    registry.update({ port });
    assert.equal(scopes.length, 2);
});

test("failed client construction releases the new scope while preserving the working registry", () => {
    let fail = false;
    const released = [];
    const registry = new ClashClientRegistry({
        axios: {
            create() {
                if (fail) throw Error("fixture construction failure");
                return { id: "working" };
            }
        },
        createAgents() {
            const index = released.length;
            released.push(false);
            return {
                dispose() {
                    released[index] = true;
                }
            };
        }
    });
    registry.update({ port: 9090 });
    fail = true;
    assert.throws(() => registry.update({ port: 9091 }), /fixture construction failure/);
    assert.deepEqual(released, [false, true]);
    assert.equal(registry.getClient().id, "working");
    assert.equal(registry.getConnectionInfo().controllerPort, 9090);
    registry.dispose();
    assert.deepEqual(released, [true, true]);
});
