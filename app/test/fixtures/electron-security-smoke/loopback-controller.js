"use strict";
const http = require("node:http");
const { WebSocketServer } = require("../../../main/node_modules/ws");

// Keep controller data and stream timers scoped to one isolated Electron run.
function createLoopbackController() {
    const timers = new Set();
    let profileResponseVersion = 0;
    const controllerConfig = {
        mode: "rule",
        "mixed-port": 7890,
        "allow-lan": false,
        "bind-address": "*",
        "log-level": "info",
        ipv6: false
    };
    const fixtureProxySelection = { GLOBAL: "Outer", Outer: "Auto", Auto: "DIRECT" };
    let fixtureConnectionOpen = true;
    let largeConnectionPayload;
    const controllerRequests = [];
    const controllerServer = http.createServer((request, response) => {
        const chunks = [];
        request.on("data", (chunk) => chunks.push(chunk));
        request.on("end", () => {
            const body = Buffer.concat(chunks).toString("utf8");
            // Diagnostics keep neither controller payloads nor authenticated query strings.
            const entry = {
                method: request.method,
                url: request.url.split("?")[0],
                origin: request.headers.origin,
                bodyBytes: Buffer.byteLength(body)
            };
            controllerRequests.push(entry);
            if (request.url === "/profile.yaml" || (request.url === "/configs" && request.method === "PUT")) {
                response.once("finish", () => {
                    entry.status = response.statusCode;
                });
            }
            if (request.url === "/profile.yaml") {
                profileResponseVersion++;
                entry.profileVersion = profileResponseVersion <= 2 ? profileResponseVersion : 0;
                response.writeHead(200, { "content-type": "text/yaml" });
                response.end(
                    `profile-version: ${profileResponseVersion}\nmixed-port: 7890\nproxies: []\nproxy-groups: []\nrules:\n  - MATCH,DIRECT\n`
                );
                return;
            }
            if (request.url === "/configs" && request.method === "GET") {
                response.writeHead(200, { "content-type": "application/json" });
                response.end(JSON.stringify(controllerConfig));
                return;
            }
            if (request.url === "/configs" && ["PATCH", "PUT"].includes(request.method)) {
                // Accepted settings must survive the renderer polling this fake core.
                try {
                    const patch = JSON.parse(body);
                    // Count only the top-level marker of our two synthetic revisions.
                    if (request.method === "PUT")
                        entry.profileVersion = Number(/^profile-version: ([12])$/m.exec(patch.payload)?.[1] || 0);
                    for (const key of Object.keys(controllerConfig)) {
                        if (Object.hasOwn(patch, key)) controllerConfig[key] = patch[key];
                    }
                } catch (_error) {}
                response.writeHead(204);
                response.end();
                return;
            }
            if (request.url === "/proxies") {
                response.writeHead(200, { "content-type": "application/json" });
                response.end(
                    JSON.stringify({
                        proxies: {
                            GLOBAL: {
                                type: "Selector",
                                now: fixtureProxySelection.GLOBAL,
                                all: ["Outer", "Auto", "DIRECT", "REJECT"]
                            },
                            Outer: { type: "Selector", now: fixtureProxySelection.Outer, all: ["Auto", "DIRECT"] },
                            Auto: { type: "Selector", now: fixtureProxySelection.Auto, all: ["DIRECT", "REJECT"] },
                            DIRECT: { type: "Direct", history: [] },
                            REJECT: { type: "Reject", history: [] }
                        }
                    })
                );
                return;
            }
            if (/^\/proxies\/[^/]+\/delay\?/.test(request.url)) {
                response.writeHead(200, { "content-type": "application/json" });
                response.end(JSON.stringify({ delay: 8 }));
                return;
            }
            if (/^\/proxies\/[^/]+$/.test(request.url) && request.method === "PUT") {
                try {
                    fixtureProxySelection[decodeURIComponent(request.url.split("/")[2])] = JSON.parse(body).name;
                } catch (_error) {}
                response.writeHead(204);
                response.end();
                return;
            }
            if (/^\/connections(?:\/[^/]+)?$/.test(request.url) && request.method === "DELETE") {
                fixtureConnectionOpen = false;
                response.writeHead(204);
                response.end();
                return;
            }
            if (request.url === "/providers/proxies") {
                response.writeHead(200, { "content-type": "application/json" });
                response.end(JSON.stringify({ providers: {} }));
                return;
            }
            if (request.url === "/version") {
                response.writeHead(200, { "content-type": "application/json" });
                response.end(JSON.stringify({ version: "v1.0.0" }));
                return;
            }
            response.writeHead(404);
            response.end();
        });
    });

    const streamServer = new WebSocketServer({ noServer: true });
    controllerServer.on("upgrade", (request, socket, head) => {
        const endpoint = request.url.split("?")[0];
        if (!["/traffic", "/connections", "/logs"].includes(endpoint)) {
            socket.destroy();
            return;
        }
        streamServer.handleUpgrade(request, socket, head, (stream) => {
            stream.on("error", () => stream.terminate());
            let sequence = 0;
            const timer = setInterval(() => {
                if (stream.readyState !== 1) return;
                sequence++;
                if (endpoint === "/traffic")
                    stream.send(JSON.stringify({ up: sequence * 1024, down: sequence * 2048 }));
                if (endpoint === "/logs" && sequence % 10 === 0)
                    stream.send(
                        JSON.stringify({
                            level: "info",
                            message: "fixture.live.log",
                            time: "12:00:00",
                            fields: [{ key: "rAddr", value: "fixture.live.test:443" }]
                        })
                    );
                if (endpoint === "/connections" && largeConnectionPayload) {
                    // Skip a tick instead of queueing another large frame behind a slow
                    // consumer. The sequence gap remains visible to the renderer probe.
                    if (sequence % 10 === 0 && !stream.bufferedAmount)
                        stream.send(
                            `{"uploadTotal":${sequence},"downloadTotal":${sequence},"connections":${largeConnectionPayload}}`
                        );
                    return;
                }
                if (endpoint === "/connections")
                    stream.send(
                        JSON.stringify({
                            uploadTotal: sequence,
                            downloadTotal: sequence,
                            connections: fixtureConnectionOpen
                                ? [
                                      {
                                          id: "fixture-connection",
                                          start: "2026-01-01T00:00:00Z",
                                          upload: sequence,
                                          download: sequence,
                                          chains: ["DIRECT"],
                                          metadata: {
                                              host: "fixture.live.test",
                                              network: "tcp",
                                              type: "HTTP",
                                              sourceIP: "127.0.0.1",
                                              sourcePort: "1234",
                                              destinationIP: "127.0.0.1",
                                              destinationPort: "80"
                                          }
                                      }
                                  ]
                                : []
                        })
                    );
            }, 100);
            timers.add(timer);
            stream.once("close", () => {
                timers.delete(timer);
                clearInterval(timer);
            });
        });
    });

    return {
        controllerServer,
        controllerRequests,
        startLoad(connections) {
            largeConnectionPayload = JSON.stringify(connections);
            return Buffer.byteLength(largeConnectionPayload);
        },
        stopLoad() {
            largeConnectionPayload = undefined;
        },
        activeStreams() {
            return timers.size;
        },
        close({ graceful = false } = {}) {
            for (const timer of timers) clearInterval(timer);
            timers.clear();
            for (const stream of streamServer.clients) {
                // A normal server shutdown must reach the peer. Abort still tears down stalled sockets.
                if (graceful && stream.readyState === stream.OPEN) stream.close(1001);
                else stream.terminate();
            }
            streamServer.close();
            controllerServer.close();
        }
    };
}
module.exports = { createLoopbackController };
