"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const vm = require("node:vm");
const redirects = require("../../main/node_modules/follow-redirects");
const { WebSocket, WebSocketServer } = require("../../main/node_modules/ws");
const { createNodeHttpAgents } = require("../../main/src/shared/core/network/node-http-agents");

async function serve(context, callback) {
    const server = http.createServer(callback);
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    context.after(
        () =>
            new Promise((resolve) => {
                server.close(resolve);
                server.closeAllConnections();
            })
    );
    return server.address().port;
}

for (const representation of ["cross-realm", "array-headers", "literal-name"])
    test(`redirects strip declared private headers across origins (${representation})`, async (context) => {
        const privateName = representation === "literal-name" ? "X|CFW-Private" : "X-CFW-Private";
        let sourcePrivate = false,
            targetPrivate = false,
            targetPublic = false;
        const target = await serve(context, (request, response) => {
            targetPrivate = Object.hasOwn(request.headers, privateName.toLowerCase());
            targetPublic = request.headers["cfw-private"] === "public-fixture";
            response.end("complete");
        });
        const source = await serve(context, (request, response) => {
            sourcePrivate = Object.hasOwn(request.headers, privateName.toLowerCase());
            response.writeHead(302, { Location: `http://127.0.0.1:${target}/target` });
            response.end();
        });
        const agents = createNodeHttpAgents();
        context.after(() => agents.dispose());
        const entries = [privateName, "private-fixture", "CFW-Private", "public-fixture"];
        const headers =
            representation === "array-headers" ? entries : { [privateName]: entries[1], "CFW-Private": entries[3] };
        const sensitiveHeaders =
            representation === "cross-realm" ? vm.runInNewContext('["X-CFW-Private"]') : [privateName];
        await new Promise((resolve, reject) => {
            const request = redirects.http.get(
                `http://127.0.0.1:${source}/redirect`,
                {
                    headers,
                    sensitiveHeaders,
                    maxRedirects: 2,
                    timeout: 5000,
                    agents: { http: agents.httpAgent, https: agents.httpsAgent }
                },
                (response) => {
                    response.on("error", reject);
                    response.once("end", resolve);
                    response.resume();
                }
            );
            request.once("error", reject);
            request.once("timeout", () => request.destroy(Error("Fixture redirect deadline")));
        });
        assert.equal(sourcePrivate, true, "the initial origin must receive the declared header");
        assert.equal(targetPrivate, false, "declared credentials must not follow a cross-origin redirect");
        assert.equal(targetPublic, true, "unrelated headers must remain available");
    });

test(
    "WebSocket automatic pong backpressure is bounded without breaking normal ping replies",
    { timeout: 7000 },
    async (context) => {
        const server = http.createServer();
        const sockets = new Set();
        server.on("connection", (socket) => {
            sockets.add(socket);
            socket.once("close", () => sockets.delete(socket));
        });
        const peers = new WebSocketServer({ server });
        context.after(async () => {
            for (const peer of peers.clients) peer.terminate();
            for (const socket of sockets) socket.destroy();
            await Promise.all([
                new Promise((resolve) => peers.close(resolve)),
                new Promise((resolve) => server.close(resolve))
            ]);
        });
        await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
        const incoming = once(peers, "connection");
        const client = new WebSocket(`ws://127.0.0.1:${server.address().port}`, {
            maxPendingAutoPongs: 2,
            handshakeTimeout: 5000
        });
        context.after(() => client.terminate());
        await once(client, "open");
        const [peer] = await incoming;
        peer.on("error", () => {
            /* Terminating the bounded client may reset the fixture's paused peer. */
        });
        const normal = once(peer, "pong");
        peer.ping("normal");
        const [reply] = await normal;
        assert.equal(reply.toString(), "normal");
        const closed = once(client, "close");
        peer.pause();
        const socket = [...sockets][0];
        socket.cork();
        for (let index = 0; index < 128; index++) peer.ping(Buffer.alloc(125));
        socket.uncork();
        let deadline;
        try {
            await Promise.race([
                closed,
                new Promise((_resolve, reject) => {
                    deadline = setTimeout(() => reject(Error("Automatic pong backlog remained unbounded")), 3000);
                })
            ]);
        } finally {
            clearTimeout(deadline);
        }
        assert.equal(client.readyState, WebSocket.CLOSED);
    }
);
