"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const Koa = require("../../main/node_modules/koa");
const getPort = require("../../main/node_modules/get-port");
const { createPacServerRuntime } = require("../../main/src/main/features/network/pac-server-runtime");

function createFixture(t, defaultPac) {
    let server;
    class ObservedKoa extends Koa {
        listen(...args) {
            assert.equal(args[1], "127.0.0.1");
            server = super.listen(...args);
            return server;
        }
    }
    const runtime = createPacServerRuntime({ Koa: ObservedKoa, getPort, defaultPac });
    // Keep Node 18's fixture transport pooled too: per-response connection close
    // can race the response on Windows. Each test owns and closes its sockets.
    const agent = new http.Agent({ keepAlive: true });
    const close = () => agent.destroy();
    t.after(() => {
        close();
        runtime.stop();
        // Node 18's server.close() leaves idle pooled sockets until the peer's
        // close arrives. Finish fixture teardown without waiting for that race.
        server?.closeAllConnections();
    });
    return {
        runtime,
        getServer: () => server,
        close,
        request(port, resource, headers) {
            return new Promise((resolve, reject) => {
                http.get({ host: "127.0.0.1", port, path: resource, headers, agent }, (response) => {
                    let body = "";
                    response.on("data", (chunk) => {
                        body += chunk;
                    });
                    response.on("error", reject);
                    response.on("end", () =>
                        resolve({
                            status: response.statusCode,
                            body,
                            type: response.headers["content-type"],
                            location: response.headers.location
                        })
                    );
                }).on("error", reject);
            });
        }
    };
}

test("PAC runtime binds loopback, renders current persisted settings and closes the replaced listener", async (t) => {
    const { runtime, request, close, getServer } = createFixture(t, "DIRECT");
    let settings = { pacContentText: "PROXY 127.0.0.1:%mixed-port%" },
        mixedPort = 7891;
    const port = await runtime.start({ getSettings: () => settings, getMixedPort: () => mixedPort });
    assert.equal(getServer().address().address, "127.0.0.1");
    assert.deepEqual(await request(port, "/pac"), {
        status: 200,
        body: "PROXY 127.0.0.1:7891",
        type: "application/x-ns-proxy-autoconfig",
        location: undefined
    });
    assert.equal((await request(port, "/other")).status, 404);
    mixedPort = 7892;
    assert.equal((await request(port, "/pac")).body, "PROXY 127.0.0.1:7892");
    const previous = getServer();
    settings = { innerServerPort: await getPort({ host: "127.0.0.1" }) };
    close();
    const replacementPort = await runtime.start({ getSettings: () => settings, getMixedPort: () => mixedPort });
    assert.equal(replacementPort, settings.innerServerPort);
    assert.notEqual(replacementPort, port);
    assert.equal(previous.listening, false);
    await assert.rejects(request(port, "/pac"), { code: "ECONNREFUSED" });
    assert.deepEqual(await request(replacementPort, "/pac"), {
        status: 200,
        body: "DIRECT",
        type: "application/x-ns-proxy-autoconfig",
        location: undefined
    });
});

test("PAC responses use the saved proxy settings independently of Host and forwarding headers", async (t) => {
    const { runtime, request } = createFixture(t, "DIRECT");
    const port = await runtime.start({
        getSettings: () => ({ pacContentText: "PROXY 127.0.0.1:%mixed-port%" }),
        getMixedPort: () => 7890
    });
    const headers = { Host: "client.example.test", "X-Forwarded-Host": "proxy.example.test" };
    assert.deepEqual(await request(port, "/pac?t=123", headers), {
        status: 200,
        body: "PROXY 127.0.0.1:7890",
        type: "application/x-ns-proxy-autoconfig",
        location: undefined
    });
    assert.equal((await request(port, "/other?next=/pac", headers)).status, 404);
});

test("PAC legacy fallback metadata and listener survive core unavailability and a mixed-port change", async (t) => {
    const { runtime, request } = createFixture(t, "PROXY 127.0.0.1:%mixed-port%");
    let mixedPort;
    const port = await runtime.start({
        getSettings: () => ({ innerServerPort: 65536 }),
        getMixedPort: () => mixedPort
    });
    assert.deepEqual(runtime.getStatus(), { port, invalidConfiguredPort: true });
    assert.equal((await request(port, "/pac")).status, 404);
    mixedPort = 7890;
    assert.equal((await request(port, "/pac")).body, "PROXY 127.0.0.1:7890");
    mixedPort = 7891;
    assert.equal((await request(port, "/pac")).body, "PROXY 127.0.0.1:7891");
    assert.equal(runtime.getStatus().port, port);
});
