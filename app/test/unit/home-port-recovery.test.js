"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { MixedPortRecoveryController } = require("../../main/src/renderer/features/home/mixed-port-recovery-controller");

function fixture(overrides = {}) {
    const state = { busy: false, connected: true, mixedPort: 0, generation: 1 };
    const events = [];
    let actual = 0;
    const dependencies = {
        state: {
            read: () => ({ ...state }),
            busy: (value) => {
                state.busy = value;
                events.push(["busy", value]);
            },
            actual: (value) => {
                state.mixedPort = value;
            },
            commit: (value, manual) => {
                state.mixedPort = value;
                events.push(["commit", value, manual]);
            }
        },
        core: {
            api: () => ({
                getConfig: async () => ({ status: 200, data: { "mixed-port": actual } }),
                patchConfig: async (data) => {
                    actual = data["mixed-port"];
                    events.push(["patch", actual]);
                    return { status: 204 };
                }
            }),
            available: async () => true,
            random: async () => 24002
        },
        persistence: {
            save: async (value) => {
                events.push(["save", value]);
            }
        },
        view: {
            show: async () => {},
            choose: async () => "manual",
            manual: async () => 24001,
            failure: async (reason) => {
                events.push(["failure", reason]);
            },
            recovered: (value) => {
                events.push(["notify", value]);
            }
        },
        time: { sleep: async () => {} }
    };
    for (const [group, values] of Object.entries(overrides)) Object.assign(dependencies[group], values);
    return {
        owner: new MixedPortRecoveryController(dependencies),
        state,
        events,
        get actual() {
            return actual;
        }
    };
}

test("random recovery does not offer the core an unchecked port", async () => {
    let choices = 0;
    const h = fixture({
        core: { available: async () => null },
        view: { choose: async () => (++choices === 1 ? "random" : "cancel") }
    });
    await h.owner.recover();
    assert.equal(h.actual, 0);
    assert.deepEqual(h.events, [
        ["busy", true],
        ["failure", "unknown"],
        ["busy", false]
    ]);
});

test("an interrupted random save cannot report success without readback or cross generations", async () => {
    for (const status of ["unavailable", "changed", "closed"]) {
        const h = fixture({
            view: { choose: async () => "random" },
            persistence: {
                save: async () => {
                    throw Error("private save error");
                },
                ...(status === "unavailable"
                    ? {}
                    : {
                          read: async () => {
                              if (status === "changed") h.state.generation++;
                              else h.owner.dispose();
                              return 24002;
                          }
                      })
            }
        });
        await h.owner.recover();
        assert.equal(h.actual, 24002);
        assert.equal(h.state.mixedPort, status === "unavailable" ? 24002 : 0);
        assert.deepEqual(h.events, [
            ["busy", true],
            ["patch", 24002],
            ...(status === "unavailable" ? [["failure", "unconfirmed"]] : []),
            ["busy", false]
        ]);
    }
});

test("port recovery coalesces competing checks and publishes manual intent only after durable save", async () => {
    let entered, release;
    const saving = new Promise((resolve) => {
            entered = resolve;
        }),
        gate = new Promise((resolve) => {
            release = resolve;
        });
    const h = fixture({
        persistence: {
            save: async () => {
                entered();
                await gate;
            }
        }
    });
    const first = h.owner.check();
    assert.equal(h.owner.check(), first);
    await saving;
    assert.equal(h.state.mixedPort, 0);
    assert.equal(h.state.busy, true);
    assert.equal(
        h.events.some(([name]) => name === "commit"),
        false
    );
    release();
    assert.equal(await first, true);
    assert.deepEqual(
        h.events.filter(([name]) => name === "commit"),
        [["commit", 24001, true]]
    );
    assert.equal(h.state.busy, false);
});

test("failed manual persistence restores the actual core port and retains previous visible configuration", async () => {
    let choices = 0;
    const h = fixture({
        persistence: {
            save: async () => {
                throw Error("synthetic disk failure");
            }
        },
        view: { choose: async () => (++choices === 1 ? "manual" : "cancel") }
    });
    await h.owner.recover();
    assert.equal(h.actual, 0);
    assert.equal(h.state.mixedPort, 0);
    assert.equal(h.state.busy, false);
    assert.deepEqual(
        h.events.filter(([name]) => name === "failure"),
        [["failure", "persist"]]
    );
    assert.equal(
        h.events.some(([name]) => name === "commit"),
        false
    );
});

test("manual recovery confirms the listener again before publishing a saved port to Home", async (t) => {
    for (const fault of ["changed", "zero", "offline", "observed", "same", "retired"])
        await t.test(fault, async () => {
            const h = fixture();
            const deps = h.owner.dependencies;
            const api = deps.core.api();
            let afterSave = 0,
                saved = false;
            deps.persistence.save = async (value, manual) => {
                h.events.push(["save", value, manual]);
                saved = true;
            };
            deps.core.api = () => ({
                ...api,
                async getConfig(options) {
                    if (saved) {
                        afterSave++;
                        assert.equal(options.timeout, 1000);
                        if (fault === "retired") h.state.generation++;
                        if (fault === "observed") h.state.mixedPort = 31002;
                        if (fault === "same") h.state.mixedPort = 24001;
                        if (fault === "offline") throw Error("private error");
                        if (fault === "changed") return { status: 200, data: { "mixed-port": 31002 } };
                        if (fault === "zero") return { status: 200, data: { "mixed-port": 0 } };
                    }
                    return api.getConfig(options);
                }
            });
            await h.owner.recover();
            const success = fault === "same";
            assert.deepEqual(h.events, [
                ["busy", true],
                ["patch", 24001],
                ["save", 24001, true],
                ...(success
                    ? [
                          ["commit", 24001, true],
                          ["notify", 24001]
                      ]
                    : fault === "retired"
                      ? []
                      : [["failure", "verify"]]),
                ["busy", false]
            ]);
            assert.equal(afterSave, 1);
            assert.equal(
                h.state.mixedPort,
                success ? 24001 : fault === "offline" ? -1 : ["retired", "zero"].includes(fault) ? 0 : 31002
            );
        });
});

test("disposing a port recovery while its dialog is pending prevents stale API writes and notifications", async () => {
    let entered, release;
    const input = new Promise((resolve) => {
            entered = resolve;
        }),
        gate = new Promise((resolve) => {
            release = resolve;
        });
    const h = fixture({
        view: {
            manual: async () => {
                entered();
                await gate;
                return 24001;
            }
        }
    });
    const recovering = h.owner.recover();
    await input;
    h.owner.dispose();
    release();
    await recovering;
    assert.deepEqual(h.events, [
        ["busy", true],
        ["busy", false]
    ]);
    assert.equal(await h.owner.check(), false);
});

test("a confirmation belonging to an earlier core generation cannot open a port dialog", async () => {
    let h;
    h = fixture({
        time: {
            sleep: async () => {
                h.state.generation++;
            }
        }
    });
    assert.equal(await h.owner.check(), false);
    assert.deepEqual(h.events, []);
});
