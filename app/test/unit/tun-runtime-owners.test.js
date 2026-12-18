"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const fs = require("node:fs");
const os = require("node:os");
const { spawn } = require("node:child_process");
const { createTunRuntime } = require("../../main/src/main/features/tun/tun-runtime");
const { createMulticastRoutes, MulticastLeasePolicy } = require("../../main/src/main/features/tun/multicast-routes");

test("a real missing child reports asynchronous ENOENT without publishing a PID or preparing routes", async (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-tap-spawn-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    let child, closed;
    let published = 0;
    const runtime = createTunRuntime({
        path,
        platform: "win32",
        arch: "x64",
        filesPath: "fixture",
        logger: { info() {} },
        childProcess: {
            spawn() {
                child = spawn(path.join(directory, "missing-helper.exe"), [], { windowsHide: true });
                closed = new Promise((resolve) => child.once("close", resolve));
                return child;
            },
            execFile() {
                assert.fail("No routes for a failed spawn");
            }
        }
    });
    await assert.rejects(
        runtime.spawnTun2socks({
            mixedPort: 7890,
            onSpawn() {
                published++;
            }
        }),
        (error) => error.code === "ENOENT"
    );
    assert.equal(published, 0);
    assert.equal(child.pid, undefined);
    await closed;
});

test("a failed spawn observer stops its exact owned process before rejecting startup", async () => {
    let killed = 0;
    const child = Object.assign(new EventEmitter(), {
        pid: 42,
        kill() {
            killed++;
            this.exitCode = 0;
            this.emit("exit", 0, null);
            return true;
        }
    });
    const runtime = createTunRuntime({
        path,
        platform: "win32",
        arch: "x64",
        filesPath: "fixture",
        logger: { info() {} },
        childProcess: {
            spawn: () => child,
            execFile() {
                assert.fail("No routes after a rejected owner publication");
            }
        }
    });
    await assert.rejects(
        runtime.spawnTun2socks({
            mixedPort: 7890,
            onSpawn() {
                throw Error("fixture observer rejected");
            }
        }),
        /observer rejected/
    );
    assert.equal(killed, 1);
    assert.equal(child.listenerCount("exit"), 0);
});

test("multicast release revalidates lease values before any native route operation", async () => {
    const routes = createMulticastRoutes({
        path,
        filesPath: "fixture",
        logger: {},
        childProcess: {
            execFile() {
                assert.fail("Invalid compensation cannot reach a native helper");
            }
        }
    });
    const valid = { changed: true, interfaceIndex: 19, originalMetric: 256, appliedMetric: 4096 };
    for (const fields of [
        { interfaceIndex: 0 },
        { interfaceIndex: "19" },
        { originalMetric: -1 },
        { appliedMetric: 65536 },
        { changed: "true" }
    ])
        await assert.rejects(routes.release({ ...valid, ...fields }), /Invalid TAP multicast route lease/);
    const policy = new MulticastLeasePolicy();
    assert.deepEqual(policy.parse(JSON.stringify({ ...valid, ignored: "not a native parameter" })), valid);
});
