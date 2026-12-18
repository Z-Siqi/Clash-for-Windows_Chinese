"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { createClashServiceApi } = require("../../main/src/main/core/network/clash-service-api");
const {
    createServiceModeManager: originalManager
} = require("../../main/src/main/features/service-mode/service-mode-manager");

function createServiceModeManager(options) {
    return originalManager({
        ...options,
        fs: require("../fixtures/async-service-files").asyncServiceFiles(options.fs)
    });
}

test("log redaction uses a backward-compatible header without blocking startup on a capability probe", async () => {
    const calls = [];
    const api = createClashServiceApi({
        getCredentials: () => ({ dataDirectory: "/fixture", token: "a".repeat(64) }),
        client: {
            get: async () => {
                throw Error("unnecessary probe");
            },
            post: async (_url, body, options) => {
                calls.push({ body, options });
                return { status: 200, headers: { "x-cfw-service-protocol": "2" } };
            }
        }
    });
    const payload = {
        path: "C:\\package\\clash-win64.exe",
        cwd: "/fixture",
        silent: false,
        redactValues: ["synthetic-value"]
    };
    await api.start(payload);
    assert.deepEqual(calls[0].body, { core: "clash-win64.exe", silent: false });
    assert.deepEqual(
        JSON.parse(Buffer.from(calls[0].options.headers["X-CFW-Log-Redactions"], "base64").toString("utf8")),
        payload.redactValues
    );
    for (const value of ["x".repeat(4097), "中".repeat(4096), "x".repeat(10000)]) {
        await api.start({ ...payload, redactValues: [value] });
        assert.equal(calls.at(-1).body.silent, true);
        assert.equal(calls.at(-1).options.headers["X-CFW-Log-Redactions"], undefined);
    }
});

test("an old helper's successful ping cannot masquerade as authenticated Service Mode", async () => {
    let headers = {};
    const api = createClashServiceApi({
        getCredentials: () => ({ dataDirectory: "/fixture", token: "a".repeat(64) }),
        client: { get: async () => ({ status: 200, headers, data: "pong" }) }
    });
    await assert.rejects(api.ping(), { code: "CFW_SERVICE_UPDATE_REQUIRED" });
    headers = { "x-cfw-service-protocol": "2" };
    assert.equal((await api.ping()).status, 200);
});

test("Windows installation permits a 12-second cold start and waits for a verified helper", async () => {
    let clock = 0,
        attempts = 0;
    const manager = createServiceModeManager({
        platform: "win32",
        arch: "x64",
        path: path.win32,
        fs: { readFileSync: () => JSON.stringify({ cores: [{ name: "clash-win64.exe" }] }), existsSync: () => false },
        getFilesPath: () => "C:\\fixture",
        getClashPath: () => "C:\\fixture-home",
        prepareCredentials: () => ({ file: "C:\\fixture-home\\credentials" }),
        sudoExec: (_command, _options, callback) => callback(null, "", ""),
        now: () => clock,
        sleep: async (milliseconds) => {
            clock += milliseconds;
        },
        serviceApi: {
            ping: async () => {
                attempts++;
                if (clock < 12000) throw Error("cold startup");
                return { status: 200 };
            }
        }
    });
    await manager.installService();
    assert.equal(clock, 12000);
    assert.equal(attempts, 121);
});

test("legacy shutdown uses only credential-free loopback probes and excludes v2 helpers", async () => {
    const calls = [];
    let probe = { status: 200, headers: {} };
    const api = createClashServiceApi({
        getCredentials: () => {
            throw Error("legacy migration must not read credentials");
        },
        client: {
            get: async (url, options) => {
                calls.push({ url, options });
                return url.endsWith("/ping") ? probe : { status: 200 };
            }
        }
    });
    assert.equal(await api.shutdownLegacy(), true);
    assert.deepEqual(
        calls.map((call) => call.url),
        ["http://127.0.0.1:53000/ping", "http://127.0.0.1:53000/shutdown"]
    );
    assert.ok(calls.every((call) => call.options.proxy === false && !call.options.headers));
    for (const response of [
        { status: 403, headers: {} },
        { status: 200, headers: { "x-cfw-service-protocol": "2" } }
    ]) {
        calls.length = 0;
        probe = response;
        assert.equal(await api.shutdownLegacy(), false);
        assert.equal(calls.length, 1);
    }
});

test("Windows explicit update stops the helper before replacing the scheduled task", async () => {
    const events = [];
    const directory = "C:\\Program Files\\Clash for Windows Service";
    const manager = createServiceModeManager({
        platform: "win32",
        arch: "x64",
        path: path.win32,
        fs: {
            existsSync: (file) => file === directory || file.startsWith(directory + "\\"),
            lstatSync: () => ({ isDirectory: () => true }),
            readFileSync: () => JSON.stringify({ cores: [{ name: "clash-win64.exe" }] })
        },
        getFilesPath: () => "C:\\fixture",
        getClashPath: () => "C:\\fixture-home",
        prepareCredentials: () => {
            events.push("credentials");
            return { file: "C:\\fixture-home\\credentials" };
        },
        sudoExec: (command, _options, callback) => {
            events.push(command.includes("schtasks /delete") ? "uninstall" : "install");
            callback(null, "", "");
        },
        serviceApi: {
            shutdown: async () => {
                events.push("authenticated shutdown");
                throw Error("old protocol");
            },
            shutdownLegacy: async () => {
                events.push("legacy shutdown");
                return true;
            },
            stop: async () => {
                throw Error("already stopped");
            },
            ping: async () => {
                events.push("verified ping");
                return { status: 200 };
            }
        }
    });
    await manager.updateService();
    assert.deepEqual(events, [
        "authenticated shutdown",
        "legacy shutdown",
        "credentials",
        "uninstall",
        "verified ping"
    ]);
});

test("healthy matching installed helper with no core is reused without elevation or credential rotation", async () => {
    const directory = "C:\\Program Files\\Clash for Windows Service";
    const files = new Set([
        directory,
        ...[
            "clash-core-service.ps1",
            "core-hashes.json",
            "clash-core-service.cmd",
            "service-config.json",
            "schtasks.xml"
        ].map((name) => path.win32.join(directory, name))
    ]);
    const mutations = [];
    const manager = createServiceModeManager({
        platform: "win32",
        arch: "x64",
        path: path.win32,
        fs: { existsSync: (file) => files.has(file) },
        hashFile: async () => "same",
        getFilesPath: () => "C:\\fixture",
        getClashPath: () => "C:\\fixture-home",
        prepareCredentials: () => {
            mutations.push("credentials");
        },
        sudoExec: () => {
            mutations.push("elevation");
        },
        serviceApi: { ping: async () => ({ status: 200 }), getCoreStatus: async () => ({ running: false }) }
    });
    assert.deepEqual(await manager.inspect(), { installed: true, reachable: true, managed: false, reason: "" });
    await manager.installService();
    assert.deepEqual(mutations, []);
});

for (const [error, reason] of [
    [Object.assign(Error("synthetic"), { response: { status: 403 } }), "CFW_SERVICE_AUTH_FAILED"],
    [Object.assign(Error("synthetic"), { code: "CFW_SERVICE_UPDATE_REQUIRED" }), "CFW_SERVICE_UPDATE_REQUIRED"],
    [Error("synthetic"), "CFW_SERVICE_UNAVAILABLE"]
]) {
    test(`installed helper reports ${reason} without reinstalling`, async () => {
        const directory = "C:\\Program Files\\Clash for Windows Service";
        const manager = createServiceModeManager({
            platform: "win32",
            arch: "x64",
            path: path.win32,
            fs: { existsSync: (file) => file === path.win32.join(directory, "service.exe") },
            getFilesPath: () => "C:\\fixture",
            getClashPath: () => "C:\\fixture-home",
            serviceApi: {
                ping: async () => {
                    throw error;
                }
            }
        });
        assert.deepEqual(await manager.inspect(), { installed: true, reachable: false, managed: false, reason });
    });
}

test("a matching authenticated POSIX v2 helper is reused even when its old protocol has no status endpoint", async () => {
    const installed = "/usr/lib/clash-for-windows-service";
    const files = new Set(
        ["clash-core-service", "core-hashes.json", "service-config.json"].map((name) =>
            path.posix.join(installed, name)
        )
    );
    const mutations = [];
    const manager = createServiceModeManager({
        platform: "linux",
        arch: "x64",
        path: path.posix,
        fs: { existsSync: (file) => files.has(file) },
        hashFile: async () => "same",
        getFilesPath: () => "/fixture",
        getClashPath: () => "/fixture-home",
        sudoExec: () => mutations.push("elevation"),
        prepareCredentials: () => mutations.push("credentials"),
        serviceApi: {
            ping: async () => ({ status: 200 }),
            getCoreStatus: async () => {
                const error = Error("legacy");
                error.response = { status: 404 };
                throw error;
            }
        }
    });
    await manager.installService();
    assert.deepEqual(await manager.inspect(), { installed: true, reachable: true, managed: false, reason: "" });
    assert.deepEqual(mutations, []);
});

test("helper status validates protocol data before granting identity and health", async () => {
    let data = { running: false, core: null },
        status = 200;
    const api = createClashServiceApi({
        getCredentials: () => ({ dataDirectory: "/fixture", token: "a".repeat(64) }),
        client: { get: async () => ({ status, data, headers: { "x-cfw-service-protocol": "2" } }) }
    });
    assert.equal((await api.getCoreStatus()).running, false);
    for (data of [
        { running: "true" },
        { running: false, core: {} },
        { running: true, capabilities: "launch-identity-v1" },
        { running: true, controllerOwned: 1 },
        { running: true, dataDirectory: null },
        { running: true, pid: -1 }
    ]) {
        await assert.rejects(api.getCoreStatus(), { code: "CFW_SERVICE_UPDATE_REQUIRED" });
    }
    status = 503;
    await assert.rejects(api.ping(), { code: "CFW_SERVICE_UNAVAILABLE" });
    status = 403;
    await assert.rejects(api.ping(), { code: "CFW_SERVICE_AUTH_FAILED" });
});
