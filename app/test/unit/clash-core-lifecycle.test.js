"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const { EventEmitter, once } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PassThrough, Writable } = require("node:stream");
const test = require("node:test");
const { ClashCoreLifecycle } = require("../../main/src/main/features/clash-core/clash-core-lifecycle");

function harness(t, overrides = {}) {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-core-lifecycle-"));
    const logs = path.join(home, "logs");
    const filesPath = path.join(home, "files");
    fs.mkdirSync(logs);
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));

    const calls = [];
    const children = [];
    let serviceReady = false,
        selectedCore,
        clock = 0;
    const childProcess = {
        spawn(...args) {
            const child = new EventEmitter();
            child.pid = 100 + children.length;
            child.stdout = new PassThrough();
            child.stderr = new PassThrough();
            child.finish = () => {
                child.emit("exit");
                child.stdout.end();
                child.stderr.end();
                child.emit("close");
            };
            child.kill = (signal) => {
                calls.push(["kill", child.pid, signal]);
                child.finish();
                return true;
            };
            calls.push(["spawn", ...args]);
            children.push(child);
            queueMicrotask(() => child.emit("spawn"));
            return child;
        }
    };
    const serviceApi = {
        async ping() {
            return { status: 200 };
        },
        async getCoreStatus() {
            return { running: serviceReady, core: selectedCore };
        },
        async start(payload) {
            calls.push(["service start", payload]);
            selectedCore = path.basename(payload.path);
            serviceReady = true;
            return { status: 200 };
        },
        async stop() {
            calls.push(["service stop"]);
            serviceReady = false;
        }
    };
    const lifecycle = new ClashCoreLifecycle({
        childProcess,
        fs,
        path,
        filesPath,
        allowedHomes: [home],
        platform: "win32",
        arch: "x64",
        clashApi: {
            async getConfig() {
                return { status: serviceReady ? 200 : 503 };
            }
        },
        logger: { info() {}, error: (message) => calls.push(["error", message]) },
        now: () => clock,
        sleep: async (milliseconds) => {
            clock += milliseconds;
        },
        ...overrides,
        serviceApi: { ...serviceApi, ...overrides.serviceApi }
    });
    const localRequest = { clashPath: home, logLevel: "silent", isLocalMode: true };
    return { home: fs.realpathSync(home), logs, filesPath, calls, children, lifecycle, childProcess, localRequest };
}

test("serialized replacement owns the selected child, suppresses stale readiness and forgets an exited PID", async (t) => {
    const { home, filesPath, calls, children, lifecycle, localRequest } = harness(t);
    const notices = [];
    assert.deepEqual(await lifecycle.start(localRequest, (...args) => notices.push(["old", ...args])), {
        processHandle: { pid: 100 },
        serviceMode: false
    });
    assert.deepEqual(calls[0].slice(1, 3), [
        path.join(filesPath, "win", "x64", "mihomo-windows-amd64.exe"),
        ["-d", home]
    ]);
    assert.deepEqual(calls[0][3], {
        cwd: path.join(filesPath, "win", "x64"),
        windowsHide: true,
        shell: false,
        detached: false,
        stdio: ["ignore", "pipe", "pipe"]
    });
    const [first] = children;
    first.kill = () => {
        // Output arriving during a stop belongs to the old child.
        first.stdout.write("RESTful API listening at: 127.0.0.1");
        queueMicrotask(first.finish);
    };
    const result = await lifecycle.start({ ...localRequest, coreType: "clash" }, (...args) =>
        notices.push(["new", ...args])
    );
    assert.deepEqual(result, { processHandle: { pid: 101 }, serviceMode: false });
    assert.equal(lifecycle.getActiveCore().binaryPath, path.join(filesPath, "win", "x64", "clash-win64.exe"));
    children[1].stderr.write("INFO [API] liste");
    children[1].stderr.write("ning addr=127.0.0.1");
    children[1].stdout.write("RESTful API listening at: 127.0.0.1");
    assert.deepEqual(notices, [["new", "ready", undefined]]);
    children[1].finish();
    assert.equal(lifecycle.getActiveCore(), null);
    await lifecycle.shutdown();
    assert.equal(
        calls.some(([operation]) => operation === "kill"),
        false
    );
});

test("a log setup failure terminates the partial child before allowing a retry", async (t) => {
    const { calls, lifecycle, localRequest } = harness(t, {
        fs: {
            ...fs,
            createWriteStream() {
                throw new Error("cannot open test log");
            }
        }
    });
    await assert.rejects(lifecycle.start({ ...localRequest, logLevel: "info" }), /cannot open test log/);
    assert.deepEqual(calls[1], ["kill", 100, "SIGKILL"]);
    assert.equal(lifecycle.getActiveCore(), null);
    assert.equal(lifecycle.getLogFile(), "");
    assert.deepEqual((await lifecycle.start(localRequest)).processHandle, { pid: 101 });
    await lifecycle.shutdown();
    assert.deepEqual(calls.at(-1), ["kill", 101, "SIGKILL"]);
});

test("an unsuccessful local spawn closes its resources and reports no process identity", async (t) => {
    const { lifecycle, localRequest } = harness(t, {
        childProcess: {
            spawn() {
                const child = new EventEmitter();
                child.stdout = new PassThrough();
                child.stderr = new PassThrough();
                queueMicrotask(() => {
                    child.emit("error", new Error("ENOENT"));
                    child.emit("close");
                });
                return child;
            }
        }
    });
    await assert.rejects(lifecycle.start(localRequest), /Packaged core failed to start/);
    assert.equal(lifecycle.getActiveCore(), null);
    await lifecycle.shutdown();
});

test("both output pipes drain before the core log is closed, with service log retention preserved", async (t) => {
    const { logs, lifecycle, localRequest, children } = harness(t);
    const expired = [
        "2000-01-01-000000.log",
        "2000-01-01-000000-a1b2c3d4.log",
        "2000-01-01-000000-12345678-1234-1234-1234-123456789abc.log"
    ];
    for (const file of [...expired, "keep.txt"]) fs.writeFileSync(path.join(logs, file), "");
    await lifecycle.start({ ...localRequest, logLevel: "info" });
    children[0].stdout.end("first pipe\n");
    await once(children[0].stdout, "end");
    children[0].stderr.write("second pipe\n");
    await lifecycle.shutdown();
    assert.equal(fs.readFileSync(lifecycle.getLogFile(), "utf8"), "first pipe\nsecond pipe\n");
    for (const file of expired) assert.equal(fs.existsSync(path.join(logs, file)), false);
    assert.equal(fs.existsSync(path.join(logs, "keep.txt")), true);
});

test("core retention uses the selected home and preserves the cutoff, unknown files, directories and active log", async (t) => {
    for (const coreType of ["mihomo", "clash"]) {
        let today = new Date(2026, 0, 15, 12);
        const { lifecycle, logs, home, localRequest } = harness(t, { logDate: () => today });
        const kept = [
            "2026-01-12-120000.log",
            "2026-01-14-111111-123456.log",
            "2026-02-01-000000.log",
            "2000-01-01-240000.log",
            "2000-01-01-126065.log",
            "2001-02-29-000000.log",
            "2000-01-01-000000-copy.log",
            "notes.log",
            "main.2000-01-01.log"
        ];
        const expired = ["2026-01-12-115959.log", "2026-01-04-010101-ab12cd34.log"];
        for (const name of [...kept, ...expired]) fs.writeFileSync(path.join(logs, name), "");
        const directory = "2000-01-01-000000.log";
        fs.mkdirSync(path.join(logs, directory));
        lifecycle.setLogRetentionDays(home, 14);
        await lifecycle.start({ ...localRequest, coreType, logLevel: "info" });
        await lifecycle.cleanupLogs();
        const active = lifecycle.getLogFile();
        assert.ok(fs.existsSync(active));
        assert.equal(fs.existsSync(path.join(logs, expired[1])), true);
        lifecycle.setLogRetentionDays(path.join(home, "other"), 1);
        await lifecycle.cleanupLogs();
        assert.equal(fs.existsSync(path.join(logs, expired[1])), true);
        lifecycle.setLogRetentionDays(home, 3);
        await lifecycle.cleanupLogs();
        assert.deepEqual(fs.readdirSync(logs).sort(), [...kept, directory, path.basename(active)].sort());
        today = new Date(2026, 0, 22, 12);
        await lifecycle.cleanupLogs();
        assert.equal(fs.existsSync(path.join(logs, kept[0])), false);
        assert.ok(fs.existsSync(active), "an idle core can keep its active log for longer than the retention period");
        await lifecycle.shutdown();
    }
});

test("the dashboard waits for a confirmed retention policy before deleting core logs", async (t) => {
    const { lifecycle, logs, home, localRequest } = harness(t, {
        deferRetention: true,
        logDate: () => new Date(2026, 0, 15, 12)
    });
    const previous = path.join(logs, "2026-01-01-000000.log");
    fs.writeFileSync(previous, "previous");
    await lifecycle.start(localRequest);
    await lifecycle.cleanupLogs();
    assert.equal(fs.readFileSync(previous, "utf8"), "previous");
    lifecycle.setLogRetentionDays(home, 30);
    await lifecycle.cleanupLogs();
    assert.ok(fs.existsSync(previous));
    lifecycle.setLogRetentionDays(home, 7);
    await lifecycle.shutdown();
    assert.equal(fs.existsSync(previous), false);
});

test("both local core pipes switch to the new day's log without a core restart", async (t) => {
    let today = new Date(2099, 11, 31, 23, 59, 59);
    const { lifecycle, localRequest, children } = harness(t, { logDate: () => today });
    const files = [];
    let rotated;
    const rotation = new Promise((resolve) => {
        rotated = resolve;
    });
    await lifecycle.start({ ...localRequest, logLevel: "info" }, (type, file) => {
        if (type === "log") files.push(file);
        if (files.length === 2) rotated();
    });
    children[0].stdout.write("yesterday\n");
    today = new Date(2100, 0, 1);
    children[0].stderr.write("today\n");
    await rotation;
    assert.equal(await lifecycle.currentLogFile(), files[1]);
    children[0].stdout.write("also today\n");
    await lifecycle.shutdown();
    assert.deepEqual(
        files.map((file) => path.basename(file)),
        ["2099-12-31-235959.log", "2100-01-01-000000.log"]
    );
    assert.equal(fs.readFileSync(files[0], "utf8"), "yesterday\n");
    assert.equal(fs.readFileSync(files[1], "utf8"), "today\nalso today\n");
});

test("service log lookup follows only a rotation from the same managed launch and home", async (t) => {
    let running = false,
        file,
        id;
    const { home, logs, lifecycle, localRequest } = harness(t, {
        serviceApi: {
            async start(request) {
                id = request.startId;
                running = true;
                return { status: 200, data: file };
            },
            async getCoreStatus() {
                return {
                    capabilities: ["launch-identity-v1"],
                    dataDirectory: home,
                    core: "mihomo-windows-amd64.exe",
                    running,
                    controllerOwned: true,
                    startId: id,
                    logFile: file
                };
            }
        },
        clashApi: { getConfig: async () => ({ status: running ? 200 : 503 }) }
    });
    file = path.join(logs, "first.log");
    await lifecycle.start({ ...localRequest, isLocalMode: false, logLevel: "info" });
    const next = (file = path.join(logs, "next.log"));
    assert.equal(await lifecycle.currentLogFile(), next);
    file = path.join(home, "outside.log");
    assert.equal(await lifecycle.currentLogFile(), next);
    id = "other";
    file = path.join(logs, "unrelated.log");
    assert.equal(await lifecycle.currentLogFile(), next);
    await lifecycle.shutdown({ preserveService: true });
});

test("scheduled service cleanup follows a verified rotation and protects the last known writer if unavailable", async (t) => {
    let running = false,
        file,
        id,
        busy = false;
    const { home, lifecycle, localRequest } = harness(t, {
        logDate: () => new Date(2026, 0, 20, 12),
        serviceApi: {
            async start(request) {
                id = request.startId;
                running = true;
                return { status: 200, data: file };
            },
            async getCoreStatus() {
                if (busy) throw Error("fixture busy");
                return {
                    capabilities: ["launch-identity-v1"],
                    dataDirectory: home,
                    core: "mihomo-windows-amd64.exe",
                    running,
                    controllerOwned: true,
                    startId: id,
                    logFile: file
                };
            }
        },
        clashApi: { getConfig: async () => ({ status: running ? 200 : 503 }) }
    });
    const first = (file = path.join(home, "logs", "2026-01-01-000000-abcd1234.log"));
    fs.writeFileSync(first, "first");
    await lifecycle.start({ ...localRequest, isLocalMode: false, logLevel: "info" });
    busy = true;
    await lifecycle.cleanupLogs();
    assert.equal(fs.readFileSync(first, "utf8"), "first");
    busy = false;
    file = path.join(home, "logs", "2026-01-10-090000-12345678-1234-1234-1234-123456789abc.log");
    fs.writeFileSync(file, "current");
    await lifecycle.cleanupLogs();
    assert.equal(fs.existsSync(first), false);
    assert.equal(fs.readFileSync(file, "utf8"), "current");
    await lifecycle.shutdown({ preserveService: true });
});

test("an asynchronous log error leaves the core owned and clears its unavailable file", async (t) => {
    const { calls, lifecycle, localRequest, children } = harness(t, {
        fs: {
            ...fs,
            createWriteStream() {
                return new Writable({
                    write(_data, _encoding, done) {
                        done(new Error("log unavailable"));
                    }
                });
            }
        }
    });
    await lifecycle.start({ ...localRequest, logLevel: "info" });
    children[0].stdout.write("output\n");
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(lifecycle.getActiveCore());
    assert.equal(lifecycle.getLogFile(), "");
    assert.deepEqual(calls.at(-1), ["error", "Core log file is unavailable"]);
    await lifecycle.shutdown();
});

test("a failed local stop retains ownership and prevents a competing child until the retry closes it", async (t) => {
    const { children, lifecycle, localRequest } = harness(t, { stopTimeout: 10 });
    await lifecycle.start(localRequest);
    const [first] = children;
    first.kill = () => false;
    await assert.rejects(lifecycle.start(localRequest), /Timed out stopping/);
    assert.equal(children.length, 1);
    assert.ok(lifecycle.getActiveCore());
    first.kill = () => {
        first.finish();
        return true;
    };
    await lifecycle.start(localRequest);
    assert.equal(children.length, 2);
    await lifecycle.shutdown();
});

test(
    "stopping a native child retires the process handle and drains its log before shutdown resolves",
    { timeout: 10000 },
    async (t) => {
        let child;
        const { lifecycle, localRequest } = harness(t, {
            childProcess: {
                spawn() {
                    child = spawn(
                        process.execPath,
                        [
                            "-e",
                            `
                process.stdout.end("stdout closed first\\n");
                setTimeout(() => process.stderr.write("RESTful API listening at: 127.0.0.1\\n"), 25);
                setInterval(() => {}, 500);
            `
                        ],
                        { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }
                    );
                    return child;
                }
            }
        });
        t.after(() => {
            if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
        });
        let notify;
        const ready = new Promise((resolve) => {
            notify = resolve;
        });
        const result = await lifecycle.start({ ...localRequest, logLevel: "info" }, (type) => {
            if (type === "ready") notify();
        });
        assert.equal(result.processHandle.pid, child.pid);
        await ready;
        await lifecycle.shutdown();
        assert.equal(lifecycle.getActiveCore(), null);
        assert.match(
            fs.readFileSync(lifecycle.getLogFile(), "utf8"),
            /stdout closed first\r?\nRESTful API listening at:/
        );
    }
);

test("lightweight startup reuses a known service identity and lightweight close preserves the owned service", async (t) => {
    const { home, filesPath, calls, lifecycle, localRequest } = harness(t);
    const service = { ...localRequest, isLocalMode: false };
    assert.deepEqual(await lifecycle.start({ ...service, lightweightMode: true }), {
        processHandle: null,
        serviceMode: true
    });
    const identity = lifecycle.getActiveCore();
    assert.ok(identity.serviceMode);
    assert.deepEqual(await lifecycle.start({ ...service, coreType: "clash", lightweightMode: true }), {
        processHandle: null,
        skipped: true
    });
    assert.equal(lifecycle.getActiveCore(), identity);
    await lifecycle.shutdown({ preserveService: true });
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0], "service start");
    assert.equal(calls[0][1].path, path.join(filesPath, "win", "x64", "mihomo-windows-amd64.exe"));
    assert.equal(calls[0][1].cwd, home);
});

test("a reachable external controller on lightweight reopen does not grant service ownership", async (t) => {
    const { calls, lifecycle, localRequest } = harness(t, {
        clashApi: {
            async getConfig() {
                return { status: 200, data: { "mixed-port": 0 } };
            }
        }
    });
    assert.deepEqual(await lifecycle.getStatus(), { connected: true, mixedPort: 0 });
    assert.deepEqual(await lifecycle.start({ ...localRequest, isLocalMode: false, lightweightMode: true }), {
        processHandle: null,
        skipped: true
    });
    assert.equal(lifecycle.getActiveCore(), null);
    await lifecycle.stop();
    assert.deepEqual(calls, [["service stop"]]);
});

test("lightweight log retention verifies the helper, controller, launch and home without taking ownership", async (t) => {
    const status = {
        running: true,
        capabilities: ["launch-identity-v1"],
        controllerOwned: false,
        startId: "fixture-launch"
    };
    const { lifecycle, home, localRequest, calls } = harness(t, {
        getControllerPort: () => 18422,
        clashApi: {
            async getConfig() {
                return { status: 200 };
            }
        },
        serviceApi: {
            async getCoreStatus({ controllerPort, extended }) {
                if (controllerPort !== 18422 || extended !== true) throw Error("unverified");
                return { ...status };
            }
        }
    });
    const active = path.join(home, "logs", "2000-01-01-000000-deadbeef.log");
    const expired = path.join(home, "logs", "2000-01-02-000000.log");
    fs.writeFileSync(active, "active");
    fs.writeFileSync(expired, "old");
    status.dataDirectory = home;
    status.logFile = active;
    await lifecycle.start({ ...localRequest, isLocalMode: false, lightweightMode: true });
    await lifecycle.cleanupLogs();
    assert.ok(fs.existsSync(expired));
    status.controllerOwned = true;
    status.dataDirectory = path.dirname(home);
    await lifecycle.cleanupLogs();
    assert.ok(fs.existsSync(expired));
    status.dataDirectory = home;
    status.logFile = path.join(home, "unrelated.log");
    await lifecycle.cleanupLogs();
    assert.ok(fs.existsSync(expired));
    status.logFile = active;
    await lifecycle.cleanupLogs();
    assert.equal(fs.existsSync(expired), false);
    status.startId = "new-launch";
    status.logFile = expired;
    await lifecycle.cleanupLogs();
    assert.equal(fs.readFileSync(active, "utf8"), "active");
    assert.equal(lifecycle.getActiveCore(), null);
    assert.equal(lifecycle.getLogFile(), "");
    await lifecycle.shutdown();
    assert.deepEqual(calls, []);
});

test("unready Service Mode confirms stop before allowing local fallback", async (t) => {
    let probes = 0;
    const { calls, lifecycle, localRequest } = harness(t, {
        clashApi: {
            async getConfig() {
                probes++;
                return { status: 503 };
            }
        }
    });
    assert.deepEqual(await lifecycle.start({ ...localRequest, isLocalMode: false }), {
        processHandle: null,
        fallback: true,
        reason: "CFW_SERVICE_START_TIMEOUT"
    });
    assert.ok(probes >= 100, "refused connections still consume the complete measured startup budget");
    assert.equal(lifecycle.getActiveCore(), null);
    assert.deepEqual(
        calls.map(([operation]) => operation),
        ["service start", "service stop"]
    );
    assert.deepEqual((await lifecycle.start(localRequest)).processHandle, { pid: 100 });
    await lifecycle.shutdown();
});

test("an uncertain service stop remains owned and prevents every replacement", async (t) => {
    const { calls, lifecycle, localRequest } = harness(t, {
        serviceApi: {
            async stop() {
                throw Error("synthetic timeout");
            }
        },
        clashApi: {
            async getConfig() {
                return { status: 503 };
            }
        }
    });
    await assert.rejects(lifecycle.start({ ...localRequest, isLocalMode: false }), {
        code: "CFW_SERVICE_STOP_UNCONFIRMED"
    });
    await assert.rejects(lifecycle.start(localRequest), { code: "CFW_SERVICE_STOP_UNCONFIRMED" });
    assert.equal(
        calls.some(([operation]) => operation === "spawn"),
        false
    );
    assert.equal(lifecycle.getServiceState().reason, "CFW_SERVICE_STOP_UNCONFIRMED");
});

test("quit waits for an in-flight service launch and rejects a replacement queued behind it", async (t) => {
    let accept, entered;
    const starting = new Promise((resolve) => {
        entered = resolve;
    });
    let serviceStops = 0;
    const { calls, lifecycle, localRequest } = harness(t, {
        serviceApi: {
            start() {
                entered();
                return new Promise((resolve) => {
                    accept = resolve;
                });
            },
            async stop() {
                serviceStops++;
            }
        }
    });
    const service = lifecycle.start({ ...localRequest, isLocalMode: false });
    await starting;
    const replacement = lifecycle.start(localRequest);
    const shutdown = lifecycle.shutdown();
    assert.equal(lifecycle.shutdown(), shutdown);
    accept({ status: 200 });
    await assert.rejects(service, /shutting down/);
    await assert.rejects(replacement, /shutting down/);
    await shutdown;
    assert.equal(serviceStops, 1);
    assert.deepEqual(calls, []);
});

test("launch validation rejects arbitrary homes, core names and log levels before native operations", async (t) => {
    const { calls, lifecycle, localRequest } = harness(t);
    await assert.rejects(lifecycle.start({ ...localRequest, clashPath: os.tmpdir() }), /outside/);
    await assert.rejects(lifecycle.start({ ...localRequest, coreType: "other" }), /selection/);
    await assert.rejects(lifecycle.start({ ...localRequest, logLevel: "everything" }), /log level/);
    assert.deepEqual(calls, []);
});
