"use strict";

const assert = require("node:assert/strict");
const http = require("node:http");
const path = require("node:path");
const { spawn } = require("node:child_process");
const { randomBytes } = require("node:crypto");
const { createClashServiceApi, SERVICE_BASE_URL } = require("../../main/src/main/core/network/clash-service-api");

// A temporary, authenticated protocol-v2 helper. The only executable and home
// are fixed by its constructor; no installed service or host configuration is used.
class ManagedCoreTestHelper {
    constructor({ binary, home, controllerPort }) {
        this.binary = binary;
        this.home = home;
        this.controllerPort = controllerPort;
        this.token = randomBytes(32).toString("hex");
        this.startId = null;
        this.child = null;
        this.launches = 0;
        this.authenticated = 0;
        this.stops = 0;
        this.server = http.createServer((request, response) => {
            this.handle(request, response).catch(() => {
                response.writeHead(500);
                response.end();
            });
        });
    }
    async listen() {
        await new Promise((resolve) => this.server.listen(0, "127.0.0.1", resolve));
        this.agent = new http.Agent({ keepAlive: true });
        const send = (method, url, body, options) => {
            assert.equal(new URL(url).origin, SERVICE_BASE_URL);
            assert.equal(options.proxy, false);
            const content = body == null ? "" : JSON.stringify(body);
            return new Promise((resolve, reject) => {
                const request = http.request(
                    {
                        host: "127.0.0.1",
                        port: this.server.address().port,
                        path: new URL(url).pathname,
                        method,
                        agent: this.agent,
                        headers: {
                            ...options.headers,
                            ...(content
                                ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(content) }
                                : {})
                        }
                    },
                    (response) => {
                        let source = "";
                        response.setEncoding("utf8");
                        response.on("data", (value) => {
                            source += value;
                        });
                        response.on("end", () =>
                            resolve({
                                status: response.statusCode,
                                headers: response.headers,
                                data: source ? JSON.parse(source) : ""
                            })
                        );
                    }
                );
                request.once("error", reject);
                request.setTimeout(options.timeout || 1000, () =>
                    request.destroy(Error("Test helper request timed out"))
                );
                request.end(content);
            });
        };
        this.api = createClashServiceApi({
            client: {
                get: (url, options) => send("GET", url, null, options),
                post: (url, body, options) => send("POST", url, body, options)
            },
            getCredentials: (home) => {
                if (home) assert.equal(home, this.home);
                return { token: this.token, dataDirectory: this.home };
            }
        });
        return this;
    }
    async handle(request, response) {
        if (request.headers.authorization !== `Bearer ${this.token}`) {
            response.writeHead(401);
            response.end();
            return;
        }
        this.authenticated++;
        response.setHeader("X-CFW-Service-Protocol", "2");
        response.setHeader("Content-Type", "application/json");
        if (request.url === "/ping") {
            response.end(JSON.stringify({ version: 2 }));
            return;
        }
        if (request.url === "/status") {
            const running = !!this.child && this.child.exitCode === null && this.child.signalCode === null;
            const port = Number(request.headers["x-cfw-controller-port"]);
            response.end(
                JSON.stringify({
                    capabilities: ["launch-identity-v1"],
                    running,
                    core: path.basename(this.binary),
                    startId: this.startId,
                    dataDirectory: this.home,
                    stage: running ? "running" : "stopped",
                    controllerOwned: running && port === this.controllerPort
                })
            );
            return;
        }
        if (request.method !== "POST") {
            response.writeHead(405);
            response.end();
            return;
        }
        if (request.url === "/start") {
            let body = "";
            for await (const chunk of request) body += chunk;
            const payload = JSON.parse(body);
            assert.equal(payload.core, path.basename(this.binary));
            assert.equal(payload.silent, true);
            assert.ok(!this.child, "exactly one owned core per helper");
            const id = request.headers["x-cfw-start-id"];
            assert.match(id, /^[a-f\d-]{36}$/);
            assert.ok(Number(request.headers["x-cfw-start-expires"]) > Date.now());
            this.startId = id;
            this.launches++;
            this.child = spawn(this.binary, ["-d", this.home, "-f", path.join(this.home, "config.yaml")], {
                windowsHide: true,
                stdio: "ignore"
            });
            await new Promise((resolve, reject) => {
                this.child.once("spawn", resolve);
                this.child.once("error", reject);
            });
            response.end("null");
            return;
        }
        if (request.url === "/stop") {
            assert.equal(request.headers["x-cfw-start-id"], this.startId);
            await this.stopChild();
            this.stops++;
            response.end("null");
            return;
        }
        response.writeHead(404);
        response.end();
    }
    async stopChild() {
        const child = this.child;
        if (!child) return;
        if (child.exitCode === null && child.signalCode === null) {
            const stopped = new Promise((resolve) => child.once("exit", resolve));
            child.kill();
            await stopped;
        }
        this.child = null;
    }
    async close() {
        await this.stopChild();
        this.agent?.destroy();
        await new Promise((resolve) => this.server.close(resolve));
    }
}
module.exports = { ManagedCoreTestHelper };
