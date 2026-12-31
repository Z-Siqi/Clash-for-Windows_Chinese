"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const axios = require("../../main/node_modules/axios/dist/node/axios.cjs");
const yaml = require("../../main/node_modules/yaml");
const { Console } = require("node:console");
const { ProfileDownloadPlanner } = require("../../main/src/workers/utility/features/profiles/profile-download-plan");
const { ProfileRequests } = require("../../main/src/workers/utility/features/profiles/profile-requests");
const { config: releaseConfig } = require("../../main/src/shared/core/release/release-info");
async function downloadResult(planner, options) {
    return (await planner.downloadProfile(options)).result;
}

const { createAxiosClient } = require("../../main/src/shared/core/network/clash-clients");
const { createLoopbackHttpAgent } = require("../fixtures/loopback-http-agent");

async function serve(t, handler) {
    const server = http.createServer(handler);
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    t.after(
        () =>
            new Promise((resolve) => {
                server.close(resolve);
                server.closeAllConnections?.();
            })
    );
    return server.address().port;
}

test("controller authentication stays on loopback when proxy environment variables are set", async (t) => {
    let proxyRequests = 0;
    let controllerRequests = 0;
    const proxyPort = await serve(t, (_request, response) => {
        proxyRequests += 1;
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ controller: false }));
    });
    const controllerPort = await serve(t, (request, response) => {
        controllerRequests += 1;
        assert.equal(/^Bearer [a-f0-9]{64}$/.test(request.headers.authorization || ""), true);
        response.setHeader("Content-Type", "application/json");
        response.end(JSON.stringify({ controller: true }));
    });
    // A child owns the hostile environment; the test never changes the user's proxy settings.
    const source = `
        const { createAxiosClient } = require("./app/main/src/shared/core/network/clash-clients");
        const axios = require("./app/main/node_modules/axios/dist/node/axios.cjs");
        const { createLoopbackHttpAgent } = require("./app/test/fixtures/loopback-http-agent");
        const httpAgent = createLoopbackHttpAgent();
        const client = createAxiosClient({ axios, controllerPort: ${controllerPort},
            secret: require("node:crypto").randomBytes(32).toString("hex") });
        client.defaults.httpAgent = httpAgent;
        client.get("/version").then(response => {
            process.stdout.write(JSON.stringify({ controller: response.data.controller }));
        }).catch(() => { process.exitCode = 1; }).finally(() => httpAgent.destroy());
    `;
    const proxy = `http://127.0.0.1:${proxyPort}`;
    const { stdout } = await promisify(execFile)(process.execPath, ["-e", source], {
        cwd: path.resolve(__dirname, "../../.."),
        windowsHide: true,
        timeout: 10000,
        env: {
            ...process.env,
            HTTP_PROXY: proxy,
            http_proxy: proxy,
            HTTPS_PROXY: proxy,
            https_proxy: proxy,
            ALL_PROXY: proxy,
            all_proxy: proxy,
            NO_PROXY: "",
            no_proxy: ""
        }
    });
    assert.equal(proxyRequests, 0, "controller requests must never reach the environment proxy");
    assert.equal(controllerRequests, 1);
    assert.equal(JSON.parse(stdout).controller, true);
});

test("controller redirects cannot send authenticated requests to another listener", async (t) => {
    let redirectedRequests = 0;
    const targetPort = await serve(t, (_request, response) => {
        redirectedRequests += 1;
        response.end("unexpected redirect");
    });
    const controllerPort = await serve(t, (_request, response) => {
        response.writeHead(302, { Location: `http://127.0.0.1:${targetPort}/` });
        response.end();
    });
    const client = createAxiosClient({
        axios,
        controllerPort,
        secret: require("node:crypto").randomBytes(32).toString("hex")
    });
    client.defaults.httpAgent = createLoopbackHttpAgent(t);
    await assert.rejects(client.get("/version"), (error) => error.response?.status === 302);
    assert.equal(redirectedRequests, 0);
});

test("subscription downloads advertise the selected core unless a profile or global header overrides it", async (t) => {
    const received = [];
    const port = await serve(t, (request, response) => {
        received.push(request.headers["user-agent"]);
        response.end("proxies: []");
    });
    const settings = {};
    const requests = new ProfileRequests({
        axios: axios.create({ proxy: false }),
        yaml,
        store: { state: { app: { settings } } }
    });
    const url = "http://127.0.0.1:" + port + "/subscription";
    await requests.directRequest(url);
    settings.proxyCore = "clash";
    await requests.directRequest(url);
    await requests.directRequest(url, {}, { "User-Agent": "profile-choice" });
    settings.headersText = "headers: {USER-AGENT: global-choice}";
    await requests.directRequest(url, {}, { "User-Agent": "profile-choice" });
    assert.deepEqual(received, [
        releaseConfig.subscriptionUserAgent,
        releaseConfig.legacySubscriptionUserAgent,
        "profile-choice",
        "global-choice"
    ]);
    assert.match(received[0], /mihomo/i);
    assert.doesNotMatch(received[1], /mihomo/i);
    assert.match(received[1], /clash/i);
});

test("subscription headers stay on the original host across a subdomain redirect chain", async (t) => {
    const visits = [];
    const privateHeaders = ["authorization", "cookie", "x-account", "x-global"];
    const port = await serve(t, (request, response) => {
        const { headers, url } = request;
        visits.push({
            host: headers.host,
            url,
            privateHeaders: privateHeaders.filter((name) => Object.hasOwn(headers, name)),
            defaultAgent: headers["user-agent"] === releaseConfig.subscriptionUserAgent,
            pragma: headers.pragma
        });
        if (url === "/start") response.writeHead(302, { Location: "/same" });
        if (url === "/same") response.writeHead(302, { Location: `http://cdn.profile.test:${port}/other` });
        if (url === "/other") response.writeHead(302, { Location: `http://profile.test:${port}/return` });
        response.end("ok");
    });
    // Exercise real HTTP redirects while keeping both hostnames on the same loopback listener.
    const settings = { headersText: "headers:\n  Cookie: fixture=yes\n  X-Global: fixture" };
    const requests = new ProfileRequests({
        axios: axios.create({
            proxy: false,
            family: 4,
            lookup: (_host, _options, callback) => callback(null, "127.0.0.1", 4)
        }),
        yaml,
        store: { state: { app: { settings } } }
    });
    const host = `profile.test:${port}`;
    const result = await requests.directRequest(
        `http://${host}/start`,
        {},
        {
            Authorization: "fixture",
            "X-Account": "fixture"
        }
    );
    assert.equal(result.status, 200);
    const defaults = { defaultAgent: true, pragma: "no-cache" };
    assert.deepEqual(visits, [
        { ...defaults, host, url: "/start", privateHeaders },
        { ...defaults, host, url: "/same", privateHeaders },
        { ...defaults, host: `cdn.${host}`, url: "/other", privateHeaders: [] },
        { ...defaults, host, url: "/return", privateHeaders: [] }
    ]);
});

test("compressed subscription responses are bounded before parsing or writing profiles", async (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-profile-network-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const compressed = zlib.gzipSync(Buffer.alloc(16 * 1024 * 1024 + 1, " "));
    const port = await serve(t, (_request, response) => {
        response.writeHead(200, { "Content-Encoding": "gzip", "Content-Length": compressed.length });
        response.end(compressed);
    });
    const store = {
        state: {
            app: { settings: {}, confData: {}, profiles: { files: [] }, clashPath: directory, profilesPath: directory }
        },
        dispatch: async () => path.join(directory, "parser.log")
    };
    const parser = new ProfileDownloadPlanner({
        store,
        axios: axios.create({ proxy: false }),
        fs,
        path,
        yaml,
        Console,
        getLanguage: () => require("../../main/src/shared/core/i18n/language").createTranslator(1),
        parseContentDisposition: () => null
    });
    const result = await parser.downloadProfile({ url: `http://127.0.0.1:${port}/profile.yaml` });
    assert.equal(result.result.success, false);
    assert.ok(result.result.message);
    assert.equal(result.mutations.length, 0);
    assert.equal(result.writes.length, 0);
    assert.deepEqual(fs.readdirSync(directory), []);
    store.state.app.settings.profileDownloadExceptionsText = yaml.stringify({
        exceptions: [
            {
                url: `http://127.0.0.1:${port}/profile.yaml`,
                maxSizeMiB: 32,
                timeoutSeconds: 180,
                processingTimeoutSeconds: 600
            }
        ]
    });
    const allowed = await parser.downloadProfile({ url: `http://127.0.0.1:${port}/profile.yaml` });
    assert.equal(allowed.result.success, true, allowed.result.message);
    assert.equal(allowed.mutations.length, 1);
    const unlisted = await parser.downloadProfile({ url: `http://127.0.0.1:${port}/profile.yaml?other=1` });
    assert.equal(unlisted.result.success, false);
    assert.equal(unlisted.mutations.length, 0);
});
