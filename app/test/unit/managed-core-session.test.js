"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { ManagedCoreSession } = require("../../main/src/main/features/clash-core/managed-core-session");

function fixture(overrides = {}) {
    let clock = 0,
        running = false,
        sent = false,
        startId = null;
    const calls = [];
    const session = new ManagedCoreSession({
        binaryPath: "/package/mihomo",
        clashPath: "/fixture",
        controllerPort: 12345,
        silent: true,
        createId: () => "11111111-1111-1111-1111-111111111111",
        now: () => clock,
        sleep: async (milliseconds) => {
            clock += milliseconds;
        },
        serviceApi: {
            ping: async () => {
                calls.push("ping");
            },
            start: async (payload) => {
                calls.push("start");
                sent = true;
                running = true;
                startId = payload.startId;
                if (overrides.timeout) {
                    clock += 4000;
                    throw Error("synthetic timeout");
                }
                return { status: 200 };
            },
            stop: async () => {
                calls.push("stop");
                if (overrides.stopTimeout) throw Error("synthetic timeout");
                running = false;
            },
            getCoreStatus: async () => {
                calls.push("status");
                if (overrides.statusUnavailable && sent) throw Error("synthetic unavailable");
                return {
                    running,
                    core: overrides.wrongCore ? "different-core" : "mihomo",
                    startId: overrides.wrongId ? "foreign-launch" : startId,
                    dataDirectory: overrides.foreignHome ? "/other" : "/fixture",
                    stage: running ? "running" : "stopped",
                    ...(!overrides.legacy
                        ? {
                              capabilities: ["launch-identity-v1"],
                              controllerOwned: running && clock >= (overrides.readyAt || 0) && !overrides.wrongOwner
                          }
                        : {})
                };
            }
        },
        clashApi: {
            getConfig: async () => ({
                status: (sent && running && clock >= (overrides.readyAt || 0)) || overrides.occupied ? 200 : 503
            })
        },
        ...overrides.dependencies
    });
    return { session, calls, now: () => clock };
}

test("one managed core survives a 4-second HTTP timeout and becomes ready after seven seconds", async () => {
    const { session, calls, now } = fixture({ timeout: true, readyAt: 7000 });
    assert.equal((await session.start()).serviceMode, true);
    assert.equal(now(), 7000);
    assert.equal(calls.filter((call) => call === "start").length, 1);
    assert.equal(calls.includes("stop"), false);
    await session.stop();
});

test("immediate connection refusals consume the full monotonic budget before confirmed cancellation", async () => {
    const { session, calls, now } = fixture({ readyAt: 15000 });
    assert.deepEqual(await session.start(), { fallback: true, reason: "CFW_SERVICE_START_TIMEOUT" });
    assert.equal(now(), 12000);
    assert.equal(calls.filter((call) => call === "stop").length, 1);
});

for (const scenario of ["wrongOwner", "wrongCore", "wrongId"]) {
    test(`${scenario} cannot turn a reachable controller into managed ownership`, async () => {
        const { session } = fixture({ [scenario]: true });
        if (scenario === "wrongId") await assert.rejects(session.start(), { code: "CFW_SERVICE_STOP_UNCONFIRMED" });
        else assert.equal((await session.start()).fallback, true);
    });
}

test("a preexisting foreign controller is neither adopted nor stopped", async () => {
    const { session, calls } = fixture({ occupied: true });
    await assert.rejects(session.start(), { code: "CFW_SERVICE_CONTROLLER_OCCUPIED" });
    await session.stop();
    assert.ok(!calls.includes("start") && !calls.includes("stop"));
});

test("an authenticated helper for a different home grants no launch or stop authority", async () => {
    const { session, calls } = fixture({ foreignHome: true });
    await assert.rejects(session.start(), { code: "CFW_SERVICE_IDENTITY_MISMATCH" });
    await session.stop();
    assert.ok(!calls.includes("start") && !calls.includes("stop"));
});

for (const scenario of ["stopTimeout", "statusUnavailable"]) {
    test(`${scenario} keeps an ambiguous launch owned and blocks fallback`, async () => {
        const { session } = fixture({ readyAt: 15000, [scenario]: true });
        await assert.rejects(session.start(), { code: "CFW_SERVICE_STOP_UNCONFIRMED" });
        await assert.rejects(session.stop(), { code: "CFW_SERVICE_STOP_UNCONFIRMED" });
    });
}

test("old v2 helper remains usable after acknowledged start and authenticated matching core status", async () => {
    const { session } = fixture({ legacy: true });
    assert.equal((await session.start()).serviceMode, true);
    await session.stop();
});

for (const wrongCore of [false, true]) {
    test(`a timed out old v2 start cannot stop or adopt a core (wrong core: ${wrongCore})`, async () => {
        const { session, calls } = fixture({ legacy: true, timeout: true, wrongCore });
        await assert.rejects(session.start(), { code: "CFW_SERVICE_STOP_UNCONFIRMED" });
        await assert.rejects(session.stop(), { code: "CFW_SERVICE_STOP_UNCONFIRMED" });
        assert.equal(calls.includes("stop"), false);
    });
}

for (const code of ["CFW_SERVICE_CREDENTIALS_MISSING", "CFW_SERVICE_UPDATE_REQUIRED", "CFW_SERVICE_AUTH_FAILED"]) {
    test(`${code} before dispatch allows local operation without issuing start or stop`, async () => {
        let mutation = false;
        const { session } = fixture({
            dependencies: {
                serviceApi: {
                    ping: async () => {
                        const error = Error("synthetic");
                        error.code = code;
                        throw error;
                    },
                    start: async () => {
                        mutation = true;
                    },
                    stop: async () => {
                        mutation = true;
                    }
                }
            }
        });
        assert.deepEqual(await session.start(), { fallback: true, reason: code });
        await session.stop();
        assert.equal(mutation, false);
    });
}

test("acknowledged POSIX v2 without status remains functional; ambiguous launch never permits fallback", async () => {
    for (const timeout of [false, true]) {
        let running = false;
        let stops = 0;
        const { session } = fixture({
            dependencies: {
                platform: "linux",
                serviceApi: {
                    ping: async () => ({ status: 200 }),
                    getCoreStatus: async () => {
                        const error = Error("legacy status absent");
                        error.response = { status: 404 };
                        throw error;
                    },
                    start: async () => {
                        running = true;
                        if (timeout) throw Error("synthetic timeout");
                        return { status: 200 };
                    },
                    stop: async () => {
                        stops++;
                        running = false;
                        return { status: 200 };
                    }
                },
                clashApi: { getConfig: async () => ({ status: running ? 200 : 503 }) }
            }
        });
        if (timeout) {
            await assert.rejects(session.start(), { code: "CFW_SERVICE_STOP_UNCONFIRMED" });
            assert.equal(stops, 0);
        } else {
            assert.equal((await session.start()).serviceMode, true);
            await session.stop();
            assert.equal(stops, 1);
        }
    }
});

test("a rejected start can never adopt a still-running earlier core", async () => {
    const { session } = fixture({
        dependencies: {
            serviceApi: {
                ping: async () => ({ status: 200 }),
                getCoreStatus: async () => ({
                    running: true,
                    core: "mihomo",
                    capabilities: ["launch-identity-v1"],
                    dataDirectory: "/fixture",
                    startId: "earlier-launch",
                    controllerOwned: true
                }),
                start: async () => ({ status: 403 }),
                stop: async () => ({ status: 200 })
            }
        }
    });
    await assert.rejects(session.start(), { code: "CFW_SERVICE_STOP_UNCONFIRMED" });
});

function requestScheduler() {
    const timers = new Set();
    return {
        setTimeoutFn(callback, delay) {
            const timer = { callback, delay };
            timers.add(timer);
            return timer;
        },
        clearTimeoutFn(timer) {
            timers.delete(timer);
        },
        expire(delay) {
            const timer = [...timers].find((candidate) => candidate.delay === delay);
            assert.ok(timer, `missing pending ${delay} ms deadline`);
            timers.delete(timer);
            timer.callback();
        }
    };
}

test("a blocked credential preflight ends before dispatching any launch", async () => {
    const scheduler = requestScheduler();
    let mutations = 0;
    const { session } = fixture({
        dependencies: {
            ...scheduler,
            serviceApi: {
                ping: () => new Promise(() => {}),
                start: async () => {
                    mutations++;
                },
                stop: async () => {
                    mutations++;
                }
            }
        }
    });
    const request = session.start();
    scheduler.expire(500);
    assert.deepEqual(await request, { fallback: true, reason: "CFW_SERVICE_UNAVAILABLE" });
    assert.equal(mutations, 0);
});

test("the complete async start request is bounded and reconciles its late child at seven seconds", async () => {
    const scheduler = requestScheduler();
    let clock = 0,
        running = false,
        startId,
        launches = 0,
        entered;
    const started = new Promise((resolve) => {
        entered = resolve;
    });
    const { session } = fixture({
        dependencies: {
            ...scheduler,
            now: () => clock,
            sleep: async (delay) => {
                clock += delay;
            },
            serviceApi: {
                ping: async () => ({ status: 200 }),
                getCoreStatus: async () => ({
                    running,
                    core: "mihomo",
                    startId,
                    dataDirectory: "/fixture",
                    capabilities: ["launch-identity-v1"],
                    controllerOwned: running && clock >= 7000
                }),
                start: (payload) => {
                    launches++;
                    running = true;
                    startId = payload.startId;
                    entered();
                    return new Promise(() => {});
                },
                stop: async () => {
                    running = false;
                    return { status: 200 };
                }
            },
            clashApi: { getConfig: async () => ({ status: running && clock >= 7000 ? 200 : 503 }) }
        }
    });
    const request = session.start();
    await started;
    clock = 4000;
    scheduler.expire(4000);
    assert.equal((await request).serviceMode, true);
    assert.equal(clock, 7000);
    assert.equal(launches, 1);
    await session.stop();
});

test("a blocked async stop is unconfirmed and retains launch ownership", async () => {
    const scheduler = requestScheduler();
    let running = false,
        startId;
    const { session } = fixture({
        dependencies: {
            ...scheduler,
            serviceApi: {
                ping: async () => ({ status: 200 }),
                getCoreStatus: async () => ({
                    running,
                    core: "mihomo",
                    startId,
                    dataDirectory: "/fixture",
                    capabilities: ["launch-identity-v1"],
                    controllerOwned: running
                }),
                start: async (payload) => {
                    running = true;
                    startId = payload.startId;
                    return { status: 200 };
                },
                stop: () => new Promise(() => {})
            },
            clashApi: { getConfig: async () => ({ status: running ? 200 : 503 }) }
        }
    });
    assert.equal((await session.start()).serviceMode, true);
    const stopped = session.stop();
    scheduler.expire(2500);
    await assert.rejects(stopped, { code: "CFW_SERVICE_STOP_UNCONFIRMED" });
    assert.equal(running, true);
});
