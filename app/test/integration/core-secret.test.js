"use strict";

require("../fixtures/compiled-templates");

const { homeWorkflow } = require("../fixtures/home-workflow");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { copyNativeBinary } = require("../fixtures/copy-native-binary");
const { createLoopbackHttpAgent } = require("../fixtures/loopback-http-agent");
const os = require("node:os");
const path = require("node:path");
const net = require("node:net");
const { spawn } = require("node:child_process");
const { randomUUID } = require("node:crypto");
const yaml = require("../../main/node_modules/yaml");
const Vuex = require("vuex");
const axios = require("../../main/node_modules/axios/dist/node/axios.cjs");
const WebSocket = require("../../main/node_modules/ws");
const { createSettingsPageOptions } = require("../../main/src/renderer/features/settings/page-options");
const { createCoreConfigRepository } = require("../../main/src/shared/features/settings/core-config-repository");
const { updateYamlValueAsync } = require("../../main/src/shared/core/storage/yaml-file");
const { resolveCoreBinaryPath } = require("../../main/src/shared/core/clash-core/core-selection");
const { createAxiosClient, createWebSocketFactory } = require("../../main/src/shared/core/network/clash-clients");

const packages = {
    "win32:x64": "win-x64",
    "win32:arm64": "win-arm64",
    "linux:x64": "linux-x64",
    "linux:arm64": "linux-arm64",
    "darwin:x64": "darwin-x64",
    "darwin:arm64": "darwin-arm64"
};
const target = packages[`${process.platform}:${process.arch}`];
const root = path.resolve(__dirname, "../../..");

async function freePort() {
    const server = net.createServer();
    await new Promise((resolve, reject) => {
        server.once("error", reject);
        server.listen(0, "127.0.0.1", resolve);
    });
    const port = server.address().port;
    await new Promise((resolve) => server.close(resolve));
    return port;
}

async function status(port, secret, httpAgent) {
    const client = createAxiosClient({ axios, controllerPort: port, secret });
    client.defaults.httpAgent = httpAgent;
    try {
        return (await client.get("/version")).status;
    } catch (error) {
        if (error.response) return error.response.status;
        // Axios errors include request headers. Never expose test credentials.
        throw Object.assign(Error("Test controller is unavailable"), { code: error.code });
    }
}

function streamStatus(port, secret) {
    return new Promise((resolve, reject) => {
        const socket = createWebSocketFactory({ WebSocket, controllerPort: port, secret })("traffic");
        const timer = setTimeout(() => finish(null), 3000);
        let done = false;
        function finish(code) {
            if (done) return;
            done = true;
            clearTimeout(timer);
            socket.terminate();
            if (code === null) reject(Error("Test controller stream is unavailable"));
            else resolve(code);
        }
        socket.on("error", () => {
            if (!done) finish(null);
        });
        socket.once("open", () => finish(101));
        socket.once("unexpected-response", (request, response) => {
            finish(response.statusCode);
            response.resume();
            request.destroy();
        });
    });
}

for (const coreType of ["mihomo", "clash"])
    test(
        `Core Secret Generate/Update authenticates HTTP and streams after ${coreType} restarts`,
        {
            skip: !target && "no packaged core for this platform",
            timeout: 30000
        },
        async (t) => {
            const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-core-secret-"));
            let child, httpAgent;
            async function stop() {
                httpAgent?.destroy();
                if (!child || child.exitCode !== null || child.signalCode !== null) return;
                const owned = child;
                await new Promise((resolve, reject) => {
                    const timer = setTimeout(() => reject(Error("Test core did not stop")), 5000);
                    owned.once("exit", () => {
                        clearTimeout(timer);
                        resolve();
                    });
                    owned.kill();
                });
            }
            t.after(async () => {
                await stop();
                fs.rmSync(home, { recursive: true, force: true });
            });
            const filesPath = path.join(root, "app/build/native", target, "static/files");
            const binary = copyNativeBinary(resolveCoreBinaryPath({ path, filesPath, coreType }), home);
            fs.copyFileSync(path.join(filesPath, "default/Country.mmdb"), path.join(home, "Country.mmdb"));
            const controllerPort = await freePort();
            const file = path.join(home, "config.yaml");
            fs.writeFileSync(
                file,
                yaml.stringify({
                    "external-controller": `127.0.0.1:${controllerPort}`,
                    "mixed-port": 0,
                    secret: "",
                    mode: "direct",
                    "log-level": "silent",
                    proxies: [],
                    "proxy-groups": [],
                    rules: []
                })
            );
            const repository = createCoreConfigRepository({ fs, path, yaml });
            async function start() {
                // A restarted core owns new sockets; credentials still vary per request.
                httpAgent = createLoopbackHttpAgent(t);
                child = spawn(binary, ["-d", home], { windowsHide: true, stdio: "ignore" });
                let failed = false;
                child.once("error", () => {
                    failed = true;
                });
                const secret = (await repository.loadAsync(home)).secret;
                const deadline = Date.now() + 10000;
                while (Date.now() < deadline) {
                    if (failed || child.exitCode !== null) throw Error("Test core exited before controller startup");
                    try {
                        if ((await status(controllerPort, secret, httpAgent)) === 200) return;
                    } catch (_) {}
                    await new Promise((resolve) => setTimeout(resolve, 50));
                }
                throw Error("Test controller did not become ready");
            }
            const labels = new Proxy({}, { get: (_object, key) => () => String(key) });
            const options = createSettingsPageOptions({
                Vuex,
                path,
                uuid: { v4: randomUUID },
                getLanguage: () => labels,
                showMessageBox: async () => ({ response: 1 }),
                updateYaml: async (targetFile, key, value) =>
                    updateYamlValueAsync({ fs, path, yaml, file: targetFile, key, value })
            });
            let restarts = 0;
            const vm = {
                clashPath: home,
                ...homeWorkflow({ runProxyOperation: async (_name, action) => action() }),
                async reloadElectron() {
                    restarts++;
                    await stop();
                    await start();
                }
            };
            await start();
            for (let rotation = 0; rotation < 2; rotation++) {
                const previous = (await repository.loadAsync(home)).secret;
                await options.methods.handleGenerateUUIDSecret.call(vm);
                const saved = await repository.loadAsync(home);
                assert.ok(
                    saved.secret !== previous && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(saved.secret)
                );
                assert.equal(saved["external-controller"], `127.0.0.1:${controllerPort}`);
                assert.equal(saved["mixed-port"], 0);
                assert.equal(await status(controllerPort, saved.secret, httpAgent), 200);
                assert.equal(await status(controllerPort, "", httpAgent), 401);
                assert.equal(await status(controllerPort, previous, httpAgent), 401);
                assert.equal(await streamStatus(controllerPort, saved.secret), 101);
                assert.equal(await streamStatus(controllerPort, ""), 401);
                assert.equal(await streamStatus(controllerPort, previous), 401);
            }
            assert.equal(restarts, 2);
        }
    );
