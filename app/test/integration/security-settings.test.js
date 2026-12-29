"use strict";

require("../fixtures/compiled-templates");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const https = require("node:https");
const http = require("node:http");
const net = require("node:net");
const { Console } = require("node:console");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { randomUUID } = require("node:crypto");
const axios = require("../../main/node_modules/axios/dist/node/axios.cjs");
const yaml = require("../../main/node_modules/yaml");
const { HttpsProxyAgent } = require("../../main/node_modules/hpagent");
const { ProfileDownloadPlanner } = require("../../main/src/workers/utility/features/profiles/profile-download-plan");
const { ProfileDownloadCommit } = require("../../main/src/main/features/profiles/profile-download-commit");
const { createProfileDownloadClient } = require("../../main/src/renderer/core/native/profile-download-client");
const { createProfilesPageOptions } = require("../../main/src/renderer/features/profiles/profiles-page-options");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { homePage, homeRuntime } = require("../fixtures/home-page");

async function downloadResult(planner, options) {
    return (await planner.downloadProfile(options)).result;
}

// Public test-only key and self-signed certificate; never trusted by the OS.
const tls = Object.fromEntries(
    ["key", "cert"].map((name) => [
        name,
        fs.readFileSync(path.join(__dirname, "../fixtures/loopback-tls", `${name}.pem`))
    ])
);

async function listen(t, server) {
    const sockets = new Set();
    server.on("connection", (socket) => {
        sockets.add(socket);
        socket.once("close", () => sockets.delete(socket));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(
        () =>
            new Promise((resolve) => {
                server.close(resolve);
                for (const socket of sockets) socket.destroy();
            })
    );
    return server.address().port;
}

async function connectProxy(t, connected = () => {}) {
    const proxy = http.createServer();
    proxy.on("connect", (request, socket, head) => {
        const destination = new URL(`http://${request.url}`);
        if (!["127.0.0.1", "localhost"].includes(destination.hostname)) {
            socket.destroy();
            return;
        }
        const target = net.connect(Number(destination.port), "127.0.0.1", () => {
            connected();
            socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
            target.write(head);
            socket.pipe(target);
            target.pipe(socket);
        });
        target.on("error", () => socket.destroy());
        socket.on("close", () => target.destroy());
        socket.on("error", () => target.destroy());
    });
    return listen(t, proxy);
}

function profile(t, settings, confData = {}) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-security-settings-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    return new ProfileDownloadPlanner({
        store: {
            state: {
                app: { settings, confData, clashPath: directory, profilesPath: directory, profiles: { files: [] } }
            },
            dispatch: async () => path.join(directory, "parser.log"),
            commit() {}
        },
        // Keep the loopback peer open long enough for Windows to drain its
        // response. TLS still uses a private, non-pooled agent for each chain.
        axios: axios.create({ proxy: false, headers: { Connection: "keep-alive" } }),
        fs,
        path,
        yaml,
        Console,
        HttpsProxyAgent,
        createProfileTime: () => `${randomUUID()}.yml`,
        parseContentDisposition: () => null,
        getLanguage: () => createTranslator(1)
    });
}

for (const throughProxy of [false, true]) {
    test(`subscription redirects strip user headers on a port change (${throughProxy ? "CONNECT proxy" : "direct"})`, async (t) => {
        const visits = [];
        const target = await listen(
            t,
            https.createServer(tls, (request, response) => {
                visits.push(request.headers);
                response.end("proxies: []\n");
            })
        );
        const destination = `https://127.0.0.1:${target}/profile`;
        const source = await listen(
            t,
            https.createServer(tls, (request, response) => {
                visits.push(request.headers);
                response.writeHead(302, { Location: request.url === "/start" ? "/next" : destination });
                response.end();
            })
        );
        const origin = `https://127.0.0.1:${source}`;
        let tunnels = 0;
        const proxyPort = throughProxy ? await connectProxy(t, () => tunnels++) : undefined;
        const settings = {
            updateProfileThroughClashProxy: throughProxy,
            unsafeURLsText: yaml.stringify({ urls: [`${origin}/start`, `${origin}/next`, destination] }),
            headersText: "headers:\n  X-Global: fixture\n  USER-AGENT: custom-client"
        };
        const parser = profile(t, settings, { "mixed-port": proxyPort });
        const result = await downloadResult(parser, { url: `${origin}/start`, headersString: "X-Account: fixture" });
        assert.equal(result.success, true, result.message);
        if (throughProxy) assert.ok(tunnels >= 2, "both origins must use the CONNECT proxy");
        assert.equal(visits.length, 3);
        for (const name of ["x-account", "x-global", "user-agent"]) {
            assert.ok(Object.hasOwn(visits[0], name));
            assert.equal(visits[1][name], visits[0][name]);
            assert.equal(Object.hasOwn(visits[2], name), false, name);
        }
    });

    test(`real loopback HTTPS 404 reaches the subscription card without private content (${throughProxy ? "CONNECT proxy" : "direct"})`, async (t) => {
        const marker = randomUUID();
        let received = 0,
            connections = 0;
        const port = await listen(
            t,
            https.createServer(tls, (request, response) => {
                received++;
                assert.ok(request.url.includes(marker) && request.headers["x-private"] === marker);
                response.writeHead(404, { "X-Private": marker });
                response.end(`proxies: []\n# ${marker}`);
            })
        );
        const url = `https://127.0.0.1:${port}/${marker}?key=${marker}`;
        const proxyPort = throughProxy ? await connectProxy(t, () => connections++) : undefined;
        const parser = profile(
            t,
            { updateProfileThroughClashProxy: throughProxy, unsafeURLsText: yaml.stringify({ urls: [url] }) },
            { "mixed-port": proxyPort }
        );
        const { store } = parser.dependencies;
        const commit = new ProfileDownloadCommit({});
        const alerts = [];
        const language = throughProxy ? 0 : 1;
        const client = createProfileDownloadClient({
            store,
            getLanguage: () => language,
            ipcRenderer: {
                async invoke(_channel, request) {
                    const plan = await parser.downloadProfile(request);
                    assert.deepEqual([plan.writes, plan.mutations, plan.checks], [[], [], []]);
                    return commit.commit(request, store.state.app.profilesPath, "new.yml", plan, () => true);
                }
            }
        });
        const labels = createTranslator(language);
        const workflow = createProfilesPageOptions({
            getLanguage: () => labels,
            downloadProfile: client.downloadProfile
        });
        const view = { $alert: ({ content }) => alerts.push(content) };
        assert.equal(await workflow.methods.updateConfig.call(view, { url, headers: `X-Private: ${marker}` }), false);
        assert.equal(received, 1);
        assert.equal(connections, throughProxy ? 1 : 0);
        assert.equal(alerts.length, 1);
        assert.ok(!alerts[0].includes(marker) && !alerts[0].includes("127.0.0.1"));
        assert.ok(alerts[0].includes(labels.failedErrorHTTP()) && alerts[0].includes("404"));
        assert.deepEqual(fs.readdirSync(store.state.app.profilesPath), []);
    });
    test(`saved certificate exceptions reach subscription downloads (${throughProxy ? "CONNECT proxy" : "direct"})`, async (t) => {
        let received = 0;
        const port = await listen(
            t,
            https.createServer(tls, (request, response) => {
                received++;
                if (request.url.startsWith("/redirect")) {
                    response.writeHead(302, { Location: request.url === "/redirect-listed" ? "/listed" : "/unlisted" });
                    response.end();
                } else response.end("proxies: []\nproxy-groups: []\nrules: []\n");
            })
        );
        const origin = `https://127.0.0.1:${port}`;
        const proxyPort = throughProxy ? await connectProxy(t) : undefined;
        const settings = { updateProfileThroughClashProxy: throughProxy };
        const parser = profile(t, settings, { "mixed-port": proxyPort });
        assert.equal((await downloadResult(parser, { url: `${origin}/listed` })).success, false);
        assert.equal(received, 0);
        settings.unsafeURLsText = yaml.stringify({
            urls: [`${origin}/listed`, `${origin}/redirect`, `${origin}/redirect-listed`]
        });
        const allowed = await downloadResult(parser, { url: `${origin}/listed` });
        assert.equal(allowed.success, true, allowed.message);
        assert.equal((await downloadResult(parser, { url: `${origin}/unlisted` })).success, false);
        assert.equal((await downloadResult(parser, { url: `${origin}/listed?other=1` })).success, false);
        assert.equal((await downloadResult(parser, { url: `${origin}/redirect` })).success, false);
        assert.equal(received, 2, "a redirect must not inherit the source URL's exception");
        const redirected = await downloadResult(parser, { url: `${origin}/redirect-listed` });
        assert.equal(redirected.success, true, redirected.message);
        assert.equal(received, 4);
        const redirectPort = await listen(
            t,
            http.createServer((_request, response) => {
                response.writeHead(302, { Location: `${origin}/listed` });
                response.end();
            })
        );
        // The explicit Clash proxy path is HTTPS-only; direct requests also cover HTTP→HTTPS redirects.
        if (!throughProxy) {
            const upgraded = await downloadResult(parser, { url: `http://127.0.0.1:${redirectPort}/` });
            assert.equal(upgraded.success, true, upgraded.message);
        }
        settings.unsafeURLsText = "urls: []\n";
        assert.equal((await downloadResult(parser, { url: `${origin}/listed` })).success, false);
        settings.unsafeURLsText = "urls: invalid\n";
        assert.equal((await downloadResult(parser, { url: `${origin}/listed` })).success, false);
        settings.unsafeURLOriginsText = yaml.stringify({ origins: [origin] });
        assert.equal((await downloadResult(parser, { url: `${origin}/changing/path?token=example` })).success, true);
        const otherPort = await listen(
            t,
            https.createServer(tls, (_request, response) => response.end("proxies: []"))
        );
        assert.equal(
            (await downloadResult(parser, { url: `https://127.0.0.1:${otherPort}/changing/path` })).success,
            false
        );
        settings.unsafeURLOriginsText = "origins: []\n";
        assert.equal((await downloadResult(parser, { url: `${origin}/changing/path?token=example` })).success, false);
    });
}

test("environment-proxy tunnels recheck certificate exceptions on redirects without changing global TLS policy", async (t) => {
    let requests = 0;
    const port = await listen(
        t,
        https.createServer(tls, (request, response) => {
            requests++;
            if (request.url === "/redirect") {
                response.writeHead(302, { Location: "/unlisted" });
                response.end();
            } else response.end("okay");
        })
    );
    const origin = `https://localhost:${port}`;
    const proxyPort = await connectProxy(t);
    // Match the other loopback TLS fixtures: let Windows drain the short
    // response before its peer closes. Each chain still has a non-pooled agent.
    const source = `
        const assert = require('node:assert/strict');
        const https = require('node:https');
        const axios = require('./app/main/node_modules/axios/dist/node/axios.cjs');
        const { createCertificateRequestOptions } = require('./app/main/src/shared/core/network/certificate-request-options');
        const origin = process.argv[1];
        const before = { ...https.globalAgent.options };
        const allowsCertificate = url => [origin + '/listed', origin + '/redirect'].includes(url);
        (async () => {
            for (const [pathname, expected] of [['/listed', true], ['/unlisted', false], ['/redirect', false]]) {
                let okay = false, failure;
                try { await axios.get(origin + pathname, { ...createCertificateRequestOptions({ url: origin + pathname, allowsCertificate }), headers: { Connection: "keep-alive" }, timeout: 3000 }); okay = true; } catch (error) { failure = error.message; }
                assert.equal(okay, expected, failure);
            }
            assert.deepEqual({ ...https.globalAgent.options }, before);
        })().then(() => process.exit(0), error => { process.stderr.write(error.message); process.exit(1); });
    `;
    const proxy = `http://127.0.0.1:${proxyPort}`;
    await promisify(execFile)(process.execPath, ["-e", source, origin], {
        cwd: path.resolve(__dirname, "../../.."),
        windowsHide: true,
        timeout: 15000,
        env: {
            ...process.env,
            HTTPS_PROXY: proxy,
            https_proxy: proxy,
            HTTP_PROXY: proxy,
            http_proxy: proxy,
            ALL_PROXY: proxy,
            all_proxy: proxy,
            NO_PROXY: "",
            no_proxy: ""
        }
    });
    assert.equal(requests, 2);
});

test("disabling advertisements blocks new requests and discards an in-flight response", async () => {
    let complete,
        requests = 0;
    const saved = [];
    const options = {
        keys: { AD_IMAGES: "ads" },
        runtimeState: { adImages: "enabled-before-startup" },
        cache: { get: () => ["cached"], put: (...args) => saved.push(args) },
        publicContent: {
            getAds: () => {
                requests++;
                return new Promise((resolve) => {
                    complete = resolve;
                });
            }
        }
    };
    const page = homePage(options);
    const model = { settings: { disableLoadingAdsLink: false } };
    const { content } = homeRuntime(model, options);
    const pending = content.ads();
    model.settings.disableLoadingAdsLink = true;
    complete({ status: 200, data: { feedback: ["late response"] } });
    await pending;
    assert.equal(saved.length, 0);
    await content.ads();
    assert.equal(requests, 1);
    const watch = page.watch["settings.disableLoadingAdsLink"];
    (watch.handler || watch).call(model, true);
    assert.deepEqual(saved, [["ads", ""]]);
});
