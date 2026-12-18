"use strict";

const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"),
    os = require("node:os"),
    path = require("node:path");
const http = require("node:http"),
    net = require("node:net"),
    childProcess = require("node:child_process");
const dgram = require("node:dgram");
const { randomUUID, randomInt } = require("node:crypto");
const { createLoopbackHttpAgent } = require("../fixtures/loopback-http-agent");
const yaml = require("../../main/node_modules/yaml");
const { copyNativeBinary } = require("../fixtures/copy-native-binary");
const { resolveCoreBinaryPath } = require("../../main/src/shared/core/clash-core/core-selection");
const { createProfilesRepository } = require("../../main/src/shared/features/profiles/profiles-repository");
const { ClashCoreLifecycle } = require("../../main/src/main/features/clash-core/clash-core-lifecycle");
const { ProfileStartup } = require("../../main/src/renderer/features/home/profile-startup");
const { ManagedCoreTestHelper } = require("../fixtures/managed-core-helper");
const { isMixedPortAvailable } = require("../../main/src/main/core/network/mixed-port-availability");

const packageNames = {
    "win32:x64": "win-x64",
    "win32:arm64": "win-arm64",
    "linux:x64": "linux-x64",
    "linux:arm64": "linux-arm64",
    "darwin:x64": "darwin-x64",
    "darwin:arm64": "darwin-arm64"
};
const packageName = packageNames[`${process.platform}:${process.arch}`];
const agent = createLoopbackHttpAgent({ after });

async function freePort(excluded = []) {
    for (let attempt = 0; attempt < 100; attempt++) {
        const server = net.createServer();
        const port = await new Promise((resolve, reject) => {
            server.once("error", (error) =>
                ["EACCES", "EADDRINUSE"].includes(error.code) ? resolve(0) : reject(error)
            );
            server.listen(attempt < 8 ? 0 : randomInt(1024, 65536), "127.0.0.1", () => {
                const port = server.address().port;
                server.close(() => resolve(port));
            });
        });
        if (
            port &&
            !excluded.includes(port) &&
            (await isMixedPortAvailable({ net, dgram, port, config: { "allow-lan": false } }))
        )
            return port;
    }
    throw Error("No loopback port available");
}
function request(port, target, token, throughProxy = false) {
    return new Promise((resolve, reject) => {
        const req = http.request(
            {
                host: "127.0.0.1",
                port,
                path: target,
                agent,
                headers: throughProxy ? { Host: new URL(target).host } : { Authorization: `Bearer ${token}` }
            },
            (response) => {
                let body = "";
                response.setEncoding("utf8");
                response.on("data", (value) => {
                    body += value;
                });
                response.on("end", () => resolve({ status: response.statusCode, body }));
            }
        );
        req.once("error", reject);
        req.setTimeout(1000, () => req.destroy(Error("Loopback request timed out")));
        req.end();
    });
}

for (const coreType of ["clash", "mihomo"])
    for (const mode of ["local", "mocked-service"]) {
        test(
            `${coreType} ${mode}: two cold starts retain authenticated base Core and loopback proxy after list recovery`,
            { skip: !packageName, timeout: 60000 },
            async (t) => {
                const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-recovery-core-"));
                let lifecycle, helper;
                const origin = http.createServer((_request, response) => {
                    response.end("local-recovery-ok");
                });
                t.after(async () => {
                    await lifecycle?.shutdown();
                    await helper?.close();
                    await new Promise((resolve) => origin.close(resolve));
                    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
                });
                await new Promise((resolve) => origin.listen(0, "127.0.0.1", resolve));
                const home = path.join(root, "data"),
                    folder = path.join(home, "profiles"),
                    filesPath = path.join(root, "files");
                fs.mkdirSync(folder, { recursive: true });
                fs.mkdirSync(path.join(home, "logs"));
                const sourceFiles = path.resolve(__dirname, "../../build/native", packageName, "static/files");
                fs.copyFileSync(
                    path.resolve(__dirname, "../../build/native/win-x64/static/files/default/Country.mmdb"),
                    path.join(home, "Country.mmdb")
                );
                const targetBinary = resolveCoreBinaryPath({ path, filesPath, coreType });
                fs.mkdirSync(path.dirname(targetBinary), { recursive: true });
                copyNativeBinary(
                    resolveCoreBinaryPath({ path, filesPath: sourceFiles, coreType }),
                    path.dirname(targetBinary)
                );
                const controllerPort = await freePort(),
                    mixedPort = await freePort([controllerPort]);
                const token = randomUUID();
                fs.writeFileSync(
                    path.join(home, "config.yaml"),
                    yaml.stringify({
                        "mixed-port": mixedPort,
                        "external-controller": `127.0.0.1:${controllerPort}`,
                        secret: token,
                        mode: "direct",
                        "allow-lan": false,
                        "bind-address": "127.0.0.1",
                        "log-level": "silent",
                        dns: { enable: false },
                        tun: { enable: false },
                        proxies: [],
                        rules: ["MATCH,DIRECT"]
                    }),
                    { mode: 0o600 }
                );
                fs.writeFileSync(path.join(folder, "list.yml"), Buffer.alloc(2752));
                const localBytes = "proxy-groups: [{name: preserved, type: select, proxies: [DIRECT]}]\nrules: []\n";
                fs.writeFileSync(path.join(folder, "1.yml"), localBytes);
                let applied = 0,
                    profiles,
                    recovery;
                const api = {
                    async getConfig() {
                        const response = await request(controllerPort, "/configs", token);
                        return { status: response.status, data: JSON.parse(response.body) };
                    }
                };
                for (let launch = 0; launch < 2; launch++) {
                    const repo = createProfilesRepository({ fs, path, yaml });
                    const startup = new ProfileStartup({
                        initialize: () => repo.initialize(folder),
                        load: async () => {
                            profiles = await repo.loadAsync(folder);
                        },
                        publishRecovery: (value) => {
                            recovery = value;
                        }
                    });
                    assert.equal(await startup.prepare(), true);
                    assert.equal(profiles.index, -1);
                    assert.equal(recovery.code, "CFW_PROFILES_RECOVERED");
                    helper = await new ManagedCoreTestHelper({ binary: targetBinary, home, controllerPort }).listen();
                    lifecycle = new ClashCoreLifecycle({
                        fs,
                        path,
                        childProcess,
                        serviceApi: helper.api,
                        clashApi: api,
                        getControllerPort: () => controllerPort,
                        allowedHomes: [home],
                        filesPath,
                        platform: process.platform,
                        arch: process.arch,
                        logger: { info() {}, error() {} }
                    });
                    const started = await lifecycle.start({
                        clashPath: home,
                        coreType,
                        isLocalMode: mode === "local",
                        logLevel: "silent"
                    });
                    assert.equal(started.serviceMode, mode !== "local");
                    const deadline = Date.now() + 12000;
                    let config;
                    while (Date.now() < deadline) {
                        try {
                            config = await api.getConfig();
                        } catch (_error) {
                            /* The authenticated controller is still starting. */
                        }
                        if (
                            config?.status === 200 &&
                            config.data["mixed-port"] === mixedPort &&
                            config.data.mode === "direct"
                        )
                            break;
                        await new Promise((resolve) => setTimeout(resolve, 25));
                    }
                    assert.equal((await lifecycle.getStatus()).connected, true);
                    assert.equal((await request(controllerPort, "/configs", "wrong")).status, 401);
                    assert.ok(config, "authenticated configuration must become available");
                    assert.equal(config.status, 200);
                    assert.equal(config.data["mixed-port"], mixedPort);
                    assert.equal(config.data.mode, "direct");
                    if (profiles.index >= 0) applied++;
                    assert.equal(applied, 0, "minimal recovery does not silently apply any local profile");
                    // The controller can answer before Go finishes opening mixed-port.
                    // Verify eventual forwarding separately, without changing readiness policy.
                    let proxied;
                    const proxyDeadline = Date.now() + 5000;
                    while (Date.now() < proxyDeadline) {
                        try {
                            proxied = await request(
                                mixedPort,
                                `http://127.0.0.1:${origin.address().port}/`,
                                undefined,
                                true
                            );
                        } catch (_error) {
                            /* A listener is still being established. */
                        }
                        if (proxied?.status === 200) break;
                        await new Promise((resolve) => setTimeout(resolve, 25));
                    }
                    assert.ok(proxied, "mixed-port must accept a loopback HTTP request");
                    assert.equal(proxied.status, 200, proxied.body);
                    assert.equal(proxied.body, "local-recovery-ok");
                    await lifecycle.shutdown();
                    lifecycle = undefined;
                    assert.equal(helper.launches, mode === "local" ? 0 : 1);
                    if (mode !== "local") {
                        assert.equal(helper.stops, 1);
                        assert.ok(helper.authenticated >= 5);
                    }
                    await helper.close();
                    helper = undefined;
                    assert.equal(fs.readFileSync(path.join(folder, "1.yml"), "utf8"), localBytes);
                }
            }
        );
    }
