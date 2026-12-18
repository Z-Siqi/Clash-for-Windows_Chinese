"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const net = require("node:net");
const dgram = require("node:dgram");
const getPort = require("../../main/node_modules/get-port");
const { registerPortIpc } = require("../../main/src/main/features/network/register-port-ipc");
const { recoverWithRandomPort } = require("../../main/src/shared/core/network/mixed-port-recovery");

test("port IPC checks real loopback sockets and rejects foreign frames and invalid ports", async (t) => {
    const owner = { mainFrame: {} };
    let handler;
    registerPortIpc({
        ipcMain: {
            handle(channel, callback) {
                assert.equal(channel, "loopback-port");
                handler = callback;
            }
        },
        getMainWindow: () => ({ webContents: owner }),
        net,
        dgram,
        getPort,
        clashApi: { getConfig: async () => ({ status: 200, data: { "allow-lan": false, "bind-address": "*" } }) }
    });
    const event = { sender: owner, senderFrame: owner.mainFrame };
    await assert.rejects(handler({ ...event, senderFrame: {} }, "random"), /sender/);
    await assert.rejects(handler({ ...event, senderFrame: {} }, "mixed-available", 23456), /sender/);
    for (const port of [0, 65536, 2.5, "bad"]) await assert.rejects(handler(event, "available", port), /Invalid/);
    await assert.rejects(handler(event, "connect", 1), /unavailable/);
    const listener = net.createServer();
    await new Promise((resolve) => listener.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise((resolve) => listener.close(resolve)));
    assert.equal(await handler(event, "available", listener.address().port), false);
    assert.equal(await handler(event, "mixed-available", listener.address().port), false);
    const random = await handler(event, "random");
    assert.ok(Number.isInteger(random) && random > 0 && random <= 65535);
    assert.equal(await handler(event, "available", random), true);
});

test("renderer mixed-port recovery works with a semantic port checker and no native net object", async () => {
    const checked = [],
        candidates = [21000, 21001];
    let chosen;
    const port = await recoverWithRandomPort({
        getPort: async () => candidates.shift(),
        checkPort: async (value) => {
            checked.push(value);
            return value === 21001;
        },
        clashApi: {
            async patchConfig(config) {
                chosen = config["mixed-port"];
                return { status: 204 };
            },
            async getConfig() {
                return { status: 200, data: { "mixed-port": chosen } };
            }
        },
        sleep: async () => {}
    });
    assert.equal(port, 21001);
    assert.deepEqual(checked, [21000, 21001]);
});

test("port probes reserve capacity before awaiting and release it after a native failure", async () => {
    const { LoopbackPorts } = require("../../main/src/main/features/network/register-port-ipc");
    const owner = { mainFrame: {} },
        event = { sender: owner, senderFrame: owner.mainFrame },
        completions = [];
    const ports = new LoopbackPorts({
        getMainWindow: () => ({ webContents: owner }),
        getPort: () => new Promise((resolve, reject) => completions.push({ resolve, reject }))
    });
    const pending = Array.from({ length: 16 }, () => ports.execute(event, "random"));
    await assert.rejects(ports.execute(event, "random"), /unavailable/);
    completions[0].reject(Error("private native failure"));
    await assert.rejects(pending[0], /^Error: Loopback port check failed$/);
    const retry = ports.execute(event, "random");
    assert.equal(completions.length, 17);
    for (const entry of completions.slice(1)) entry.resolve(23456);
    assert.deepEqual(await Promise.all([...pending.slice(1), retry]), Array(16).fill(23456));
});
