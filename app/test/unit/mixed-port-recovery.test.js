"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const { EventEmitter } = require("node:events");
const getPort = require("../../main/node_modules/get-port");
const { wildcardRestriction } = require("../fixtures/wildcard-restriction");
const {
    isTcpPortAvailable,
    findAvailableTcpPort,
    applyAndVerifyMixedPort,
    confirmMixedPortConflict,
    recoverWithRandomPort
} = require("../../main/src/shared/core/network/mixed-port-recovery");

test("TCP port checks reject an occupied port and random selection is rechecked", async (t) => {
    const server = net.createServer();
    await new Promise((resolve, reject) => server.listen(0, "127.0.0.1", resolve).once("error", reject));
    t.after(() => server.close());
    assert.equal(await isTcpPortAvailable({ net, port: server.address().port, host: "127.0.0.1" }), false);
    const host = "127.0.0.1";
    const checked = [];
    const available = await findAvailableTcpPort({
        getPort: () => getPort({ host }),
        checkPort: (port) => {
            checked.push(port);
            return isTcpPortAvailable({ net, port, host });
        }
    });
    assert.ok(Number.isInteger(available) && available > 0);
    assert.equal(checked.at(-1), available);
    assert.equal(await isTcpPortAvailable({ net, port: available, host }), true);
});

test("the default TCP candidate search and recheck use real OS sockets in an isolated guest", async (t) => {
    const restriction = wildcardRestriction();
    if (restriction) return t.skip(restriction);
    const available = await findAvailableTcpPort({ getPort, net });
    assert.ok(Number.isInteger(available) && available > 0);
    assert.equal(await isTcpPortAvailable({ net, port: available }), true);
});

test("a local EADDRINUSE in the default TCP probe excludes that port before a fresh candidate", async () => {
    const candidates = [24001, 24001, 24002];
    const attempts = [];
    const fakeNet = {
        createServer() {
            const socket = new EventEmitter();
            socket.listen = ({ port }) => {
                attempts.push(port);
                if (port === 24001) socket.emit("error", { code: "EADDRINUSE" });
                else socket.emit("listening");
            };
            socket.close = (callback) => callback();
            return socket;
        }
    };
    const selected = await findAvailableTcpPort({ net: fakeNet, getPort: () => candidates.shift() });
    assert.equal(selected, 24002);
    assert.deepEqual(attempts, [24001, 24002]);
});

test("mixed port application is accepted only after the core reports the requested listener", async () => {
    let configured = 0;
    const calls = [];
    const clashApi = {
        async patchConfig(value) {
            calls.push(["patch", value]);
            configured = value["mixed-port"];
            return { status: 204 };
        },
        async getConfig() {
            calls.push(["get"]);
            return { status: 200, data: { "mixed-port": configured } };
        }
    };
    assert.equal(await applyAndVerifyMixedPort({ clashApi, port: 23456, sleep: async () => {} }), true);
    assert.deepEqual(calls, [["patch", { "mixed-port": 23456 }], ["get"]]);
});

test("mixed port conflict requires consecutive connected-core confirmations", async () => {
    const values = [0, 7890];
    const transient = await confirmMixedPortConflict({
        clashApi: { getConfig: async () => ({ status: 200, data: { "mixed-port": values.shift() } }) },
        sleep: async () => {}
    });
    assert.equal(transient, false);

    let probes = 0;
    const persistent = await confirmMixedPortConflict({
        clashApi: {
            getConfig: async () => {
                probes += 1;
                return { status: 200, data: { "mixed-port": 0 } };
            }
        },
        sleep: async () => {}
    });
    assert.equal(persistent, true);
    assert.equal(probes, 3);

    assert.equal(
        await confirmMixedPortConflict({
            clashApi: { getConfig: async () => ({ status: 503, data: { "mixed-port": 0 } }) },
            sleep: async () => {}
        }),
        false
    );
});

test("random recovery excludes a candidate rejected by the core and retries", async () => {
    const candidates = [24001, 24002];
    const checked = [];
    let index = 0;
    const patched = [];
    const clashApi = {
        async patchConfig(value) {
            patched.push(value["mixed-port"]);
            return { status: 204 };
        },
        async getConfig() {
            const requested = patched.at(-1);
            return { status: 200, data: { "mixed-port": requested === 24001 ? 0 : requested } };
        }
    };
    const fakeNet = {
        createServer() {
            const handlers = {};
            return {
                once(name, handler) {
                    handlers[name] = handler;
                    return this;
                },
                removeAllListeners() {},
                listen(options) {
                    checked.push(options);
                    handlers.listening();
                },
                close(callback) {
                    callback();
                }
            };
        }
    };
    const port = await recoverWithRandomPort({
        getPort: async () => candidates[index++],
        net: fakeNet,
        clashApi,
        sleep: async () => {},
        attempts: 2
    });
    assert.equal(port, 24002);
    assert.deepEqual(
        checked,
        candidates.map((port) => ({ port, host: undefined, exclusive: true }))
    );
    assert.deepEqual(patched, [24001, 24002]);
});

test("injected port probes work without a network adapter and missing probes fail clearly", async () => {
    const probes = [];
    const port = await findAvailableTcpPort({
        getPort: async () => 24003,
        checkPort: async (candidate) => {
            probes.push(candidate);
            return true;
        }
    });
    assert.equal(port, 24003);
    assert.deepEqual(probes, [24003]);
    await assert.rejects(isTcpPortAvailable({ port: 24003 }), /network adapter/);
    assert.equal(await isTcpPortAvailable({ port: 0 }), false);
});
