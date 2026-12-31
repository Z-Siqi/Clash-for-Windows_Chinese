"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { EventEmitter, once } = require("node:events");
const fs = require("node:fs");
const net = require("node:net");
const os = require("node:os");
const path = require("node:path");
const { test } = require("node:test");
const axios = require("../../main/node_modules/axios/dist/node/axios.cjs");
const { copyNativeBinary, removeNativeFixture } = require("../fixtures/copy-native-binary");
const { createLoopbackHttpAgent } = require("../fixtures/loopback-http-agent");
const { targets } = require("../../../scripts/build/mihomo-dependency");
const { ClashCoreLifecycle } = require("../../main/src/main/features/clash-core/clash-core-lifecycle");
const { resolveCoreBinaryPath } = require("../../main/src/shared/core/clash-core/core-selection");
const { createAxiosClient } = require("../../main/src/shared/core/network/clash-clients");
const { createClashApi } = require("../../main/src/shared/core/network/clash-api");

const target = Object.values(targets).find(
    ({ platform, arch }) => platform === process.platform && arch === process.arch
);

async function freePort() {
    const server = net.createServer();
    const listening = once(server, "listening");
    server.listen(0, "127.0.0.1");
    await listening;
    const { port } = server.address();
    await new Promise((resolve) => server.close(resolve));
    return port;
}

test(
    "the host lifecycle switches between the packaged cores and closes their native processes",
    {
        skip: !target && "no packaged core for this platform",
        timeout: 20000
    },
    async (t) => {
        const controllerPort = await freePort();
        const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-native-core-lifecycle-"));
        const filesPath = path.join(home, "files");
        const packagedFiles = path.resolve(__dirname, "../../build/native", target.directory, "static", "files");
        const client = createAxiosClient({ axios, controllerPort });
        client.defaults.httpAgent = createLoopbackHttpAgent(t);
        const children = [];
        const lifecycle = new ClashCoreLifecycle({
            fs,
            path,
            allowedHomes: [home],
            filesPath,
            ...target,
            childProcess: {
                spawn(...args) {
                    const child = spawn(...args);
                    children.push(child);
                    return child;
                }
            },
            clashApi: createClashApi({ getClient: () => client }),
            serviceApi: { async stop() {} },
            logger: { info() {}, error() {} }
        });
        t.after(async () => {
            await lifecycle.shutdown();
            removeNativeFixture(home);
        });
        fs.mkdirSync(path.join(home, "logs"));
        fs.copyFileSync(path.join(packagedFiles, "default", "Country.mmdb"), path.join(home, "Country.mmdb"));
        fs.writeFileSync(
            path.join(home, "config.yaml"),
            [
                `external-controller: 127.0.0.1:${controllerPort}`,
                "mixed-port: 0",
                "mode: direct",
                "log-level: info",
                "proxies: []",
                "proxy-groups: []",
                "rules: []",
                ""
            ].join("\n")
        );

        for (const coreType of ["mihomo", "clash"]) {
            const binaryPath = resolveCoreBinaryPath({ path, filesPath, ...target, coreType });
            fs.mkdirSync(path.dirname(binaryPath), { recursive: true });
            copyNativeBinary(
                resolveCoreBinaryPath({ path, filesPath: packagedFiles, ...target, coreType }),
                path.dirname(binaryPath)
            );
            const notifications = new EventEmitter();
            const deadline = Date.now() + 8000;
            const ready = once(notifications, "ready", { signal: AbortSignal.timeout(8000) });
            const [start] = await Promise.all([
                lifecycle.start({ clashPath: home, coreType, isLocalMode: true }, (type) => notifications.emit(type)),
                ready
            ]);
            assert.equal(start.processHandle.pid, children.at(-1).pid);
            assert.deepEqual(lifecycle.getActiveCore(), { binaryPath, serviceMode: false });
            // The native listener log can precede its first accepted Windows socket.
            // Verify actual controller readiness within the original startup budget.
            let connected = false;
            while (Date.now() < deadline && !connected) {
                connected = (await lifecycle.getStatus(Math.min(500, Math.max(1, deadline - Date.now())))).connected;
                if (!connected) await new Promise((resolve) => setTimeout(resolve, 50));
            }
            assert.equal(connected, true);
            const log = lifecycle.getLogFile();
            const archive = path.join(home, "logs", "2000-01-01-000000.log");
            fs.writeFileSync(archive, "expired");
            lifecycle.setLogRetentionDays(fs.realpathSync(home), coreType === "mihomo" ? 3 : 1);
            await lifecycle.cleanupLogs();
            assert.ok(fs.existsSync(log));
            assert.equal(fs.existsSync(archive), false);
            assert.equal(lifecycle.getActiveCore().binaryPath, binaryPath);
        }
        assert.ok(children[0].exitCode !== null || children[0].signalCode !== null);
        await lifecycle.shutdown();
        assert.ok(children[1].exitCode !== null || children[1].signalCode !== null);
        assert.equal((await lifecycle.getStatus()).connected, false);
        assert.equal(lifecycle.getActiveCore(), null);
        assert.match(fs.readFileSync(lifecycle.getLogFile(), "utf8"), /listening/i);
    }
);
