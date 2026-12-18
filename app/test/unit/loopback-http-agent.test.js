"use strict";

const assert = require("node:assert/strict");
const { once } = require("node:events");
const http = require("node:http");
const { test } = require("node:test");
const { monitorEventLoopDelay } = require("node:perf_hooks");
const axios = require("../../main/node_modules/axios/dist/node/axios.cjs");
const { createLoopbackHttpAgent } = require("../fixtures/loopback-http-agent");

test("owned loopback transport preserves HTTP responses, sends writes once and closes only its sockets", async (t) => {
    let writes = 0,
        connections = 0,
        receivedRequests = 0,
        close;
    const delay = monitorEventLoopDelay({ resolution: 20 });
    delay.enable();
    t.after(() => delay.disable());
    const server = http.createServer((request, response) => {
        receivedRequests++;
        if (request.method === "POST") {
            writes++;
            response.writeHead(204);
        } else response.writeHead(request.url === "/denied" ? 401 : 200);
        response.end();
    });
    server.on("connection", () => {
        connections++;
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(
        () =>
            new Promise((resolve) => {
                server.close(resolve);
                server.closeAllConnections();
            })
    );
    const agent = createLoopbackHttpAgent({
        after(callback) {
            close = callback;
            t.after(callback);
        }
    });
    const otherAgent = createLoopbackHttpAgent(t);
    const client = axios.create({
        baseURL: `http://127.0.0.1:${server.address().port}`,
        proxy: false,
        httpAgent: agent,
        timeout: 5000,
        validateStatus: () => true
    });
    async function request(method, route, ...args) {
        try {
            return await client[method](route, ...args);
        } catch (error) {
            const sockets = Object.values(agent.sockets)
                .flat()
                .map((socket) => ({
                    connecting: socket.connecting,
                    destroyed: socket.destroyed,
                    bytesRead: socket.bytesRead,
                    bytesWritten: socket.bytesWritten
                }));
            if (error instanceof Error)
                error.message += `; owned loopback state=${JSON.stringify({
                    method,
                    route,
                    connections,
                    receivedRequests,
                    maxEventLoopDelayMs: Math.round(delay.max / 1e6),
                    sockets
                })}`;
            throw error;
        }
    }
    delay.reset();
    assert.equal((await request("get", "/version")).status, 200);
    assert.equal((await request("get", "/denied")).status, 401);
    assert.equal((await request("post", "/config", {})).status, 204);
    assert.equal(writes, 1);
    assert.equal(connections, 1, "completed requests must reuse the owned socket");
    assert.equal((await request("get", "/version", { httpAgent: otherAgent })).status, 200);
    assert.equal(connections, 2);
    const socket = Object.values(agent.freeSockets).flat()[0];
    assert.ok(socket);
    const closed = once(socket, "close");
    close();
    await closed;
    assert.equal(socket.destroyed, true);
    assert.equal((await request("get", "/version", { httpAgent: otherAgent })).status, 200);
    assert.equal(connections, 2, "closing one transport must leave the other owned socket usable");
});
