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
