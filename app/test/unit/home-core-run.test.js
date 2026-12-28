"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { HomeCoreRunController } = require("../../main/src/renderer/features/home/core-run-controller");

function fixture() {
    const events = [],
        state = {
            generation: 1,
            controller: 12345,
            applyRevision: 1,
            stopping: false,
            initializing: false,
            launching: false,
            restarting: false,
            serviceBusy: false,
            applying: false,
            portRecovery: false,
            proxyOperation: ""
        };
    let launch,
        answer,
        clock = 0;
    const dependencies = {
        state: {
            read: () => ({ ...state }),
            next: () => {
                state.generation++;
            },
            restarting: (value) => {
                state.restarting = value;
            },
            launching: (value) => {
                state.launching = value;
            },
            status: (status) => events.push(["status", status]),
            resetError() {},
            process: (value) => events.push(["process", value]),
            mixedPort: (port) => events.push(["port", port]),
            localFallback: () => events.push(["fallback"]),
            logFile: (file) => events.push(["log", file])
        },
        transport: {
            create: () => ({
                start: async (options) => {
                    launch = options;
                    return new Promise((resolve) => {
                        answer = resolve;
                    });
                },
                stop: async () => events.push(["stop"]),
                getStatus: async () => ({ connected: true, mixedPort: 24000 })
            }),
            api: () => ({})
        },
        configuration: {
            start: () => ({
                clashPath: "/fixture",
                binaryPath: "/package/core",
                isLocalMode: true,
                portableMode: false,
                devMode: true,
                lightweightMode: false,
                clashApi: {},
                startupErrorMessage: "startup failed"
            }),
            stop: () => ({ processHandle: null, lightweightMode: false, platform: "fixture" })
        },
        actions: {
            stop: async () => events.push(["requested-stop"]),
            start: async () => events.push(["requested-start"]),
            ready: async () => true,
            status: async () => "connected"
        },
        statuses: { connected: "connected", disconnected: "disconnected" },
        time: {
            now: () => clock,
            sleep: async (ms) => {
                clock += ms;
            },
            readinessTimeout: 300
        }
    };
    return {
        owner: new HomeCoreRunController(dependencies),
        dependencies,
        state,
        events,
        get launch() {
            return launch;
        },
        complete: (value) => answer(value)
    };
}

test("a startup readiness event cannot publish a false disconnect after a newer profile apply", async () => {
    const h = fixture();
    const spawned = h.owner.spawn();
    h.complete({});
    await spawned;
    let release;
    const first = new Promise((resolve) => (release = resolve));
    const replies = [
        first,
        { connected: true, mixedPort: 7000 },
        { connected: false },
        { connected: true, mixedPort: 7001 }
    ];
    h.dependencies.transport.create = () => ({ getStatus: async () => replies.shift() });
    h.dependencies.actions.status = () => h.owner.status();
    const late = h.launch.onCoreReady();
    assert.equal(await h.owner.ready(), true);
    h.dependencies.state.status("connected");
    h.state.applyRevision++;
    release({ connected: true, mixedPort: 6000 });
    await late;
    assert.deepEqual(h.events, [
        ["port", 7000],
        ["status", "connected"]
    ]);

    // Ready events initiated after that apply still report an actual outage and recovery.
    h.events.length = 0;
    await h.launch.onCoreReady();
    await h.launch.onCoreReady();
    assert.deepEqual(h.events, [
        ["port", -1],
        ["status", "disconnected"],
        ["port", 7001],
        ["status", "connected"]
    ]);
    assert.equal(replies.length, 0);
});

test("a disposed Home run cannot publish a late process, log, ready event or service fallback", async () => {
    const h = fixture();
    const pending = h.owner.spawn();
    h.owner.dispose();
    h.dependencies.actions.status = async () => {
        throw Error("a retired callback cannot read a replacement controller");
    };
    h.complete({ processHandle: { pid: 123 } });
    await pending;
    h.launch.onLogFile("fixture.log");
    await h.launch.onCoreReady();
    await h.launch.onServiceFallback();
    await h.owner.stop();
    assert.equal(await h.owner.status(), "disconnected");
    assert.deepEqual(h.events, []);
});

test("a generation change before spawn acknowledgement does not transfer an old process identity", async () => {
    const h = fixture();
    const pending = h.owner.spawn();
    h.state.generation++;
    h.complete({ processHandle: { pid: 123 } });
    await pending;
    assert.deepEqual(h.events, []);
});

test("restart releases its operation after readiness failure and a replacement can acquire it", async () => {
    const h = fixture();
    h.dependencies.actions.ready = async () => false;
    assert.equal(await h.owner.restart(), false);
    assert.equal(h.state.restarting, false);
    assert.equal(h.state.launching, false);
    h.dependencies.actions.ready = async () => true;
    assert.equal(await h.owner.restart(), true);
    assert.deepEqual(
        h.events.filter(([name]) => name === "requested-start"),
        [["requested-start"], ["requested-start"]]
    );
});

test("core readiness has a bounded deadline and cancellation retires the pending loop", async () => {
    const h = fixture();
    h.dependencies.actions.status = async () => "disconnected";
    assert.equal(await h.owner.ready(), false);
    h.owner.dispose();
    assert.equal(await h.owner.ready(), false);
});

test("a wake deadline hands off to normal polling without publishing a port or retiring a new session", async () => {
    for (const change of ["timeout", "switch", "suspend"]) {
        const h = fixture();
        let probes = 0,
            awake = true;
        h.dependencies.transport.create = () => ({
            async getStatus() {
                probes++;
                if (change === "switch") h.state.applyRevision++;
                if (change === "suspend") awake = false;
                if (probes === 1) throw Error("interrupted");
                return { connected: false, mixedPort: 0 };
            }
        });
        assert.equal(await h.owner.ready(() => awake), false);
        assert.equal(probes, change === "timeout" ? 3 : 1);
        assert.deepEqual(h.events, change === "timeout" ? [["status", "disconnected"]] : []);
    }
});

test("restart holds its guard while settings persist and does not stop Core on a failed write", async () => {
    const h = fixture();
    let fail;
    h.dependencies.persistence = {
        flush: () =>
            new Promise((_resolve, reject) => {
                fail = reject;
            })
    };
    const operation = h.owner.restart();
    assert.equal(h.state.restarting, true);
    assert.equal(await h.owner.restart(), false);
    assert.deepEqual(h.events, []);
    fail(Error("write failed"));
    assert.equal(await operation, false);
    assert.equal(h.state.restarting, false);
    assert.equal(h.state.launching, false);
    assert.deepEqual(h.events, []);
});

test("direct spawn reads confirmed settings after persistence and retires on teardown during the wait", async () => {
    for (const dispose of [false, true]) {
        const h = fixture();
        let finish;
        h.dependencies.persistence = {
            flush: () =>
                new Promise((resolve) => {
                    finish = resolve;
                })
        };
        const operation = h.owner.spawn();
        assert.equal(h.launch, undefined);
        if (dispose) h.owner.dispose();
        h.state.controller++;
        finish();
        await Promise.resolve();
        if (!dispose) {
            assert.ok(h.launch);
            h.complete({ processHandle: { pid: 42 } });
        }
        await operation;
        assert.equal(
            h.events.some(([name]) => name === "process"),
            !dispose
        );
    }
});
