"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { EventEmitter } = require("node:events");
const { runElectronSecuritySmoke } = require("../../../scripts/run-electron-security-smoke");

test("Electron smoke refuses a packaged app before spawning or touching a profile", async () => {
    let spawned = false;
    await assert.rejects(
        runElectronSecuritySmoke({
            binary: "/missing/packaged-app.exe",
            spawnProcess() {
                spawned = true;
            }
        }),
        /stock Electron runtime/
    );
    assert.equal(spawned, false);
});

function stockRuntime(t) {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-smoke-runner-test-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    fs.mkdirSync(path.join(directory, "resources"));
    fs.writeFileSync(path.join(directory, "resources/default_app.asar"), "fixture");
    return path.join(directory, "electron");
}

test("smoke waits for its owned child before protocol comparison and temporary cleanup", async (t) => {
    const order = [];
    const result = await runElectronSecuritySmoke({
        binary: stockRuntime(t),
        registrationReader: () => {
            order.push("read");
            return { unchanged: true };
        },
        spawnProcess(_file, _args, { env }) {
            fs.writeFileSync(env.CFW_SECURITY_SMOKE_RESULT, JSON.stringify({ ok: true }));
            const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null });
            child.kill = () => {
                order.push("stop");
                child.exitCode = 0;
                child.emit("exit", 0);
            };
            return child;
        },
        removeTemporary(directory, options) {
            order.push("remove");
            fs.rmSync(directory, options);
        }
    });
    assert.deepEqual(order, ["read", "stop", "read", "remove"]);
    assert.equal(result.protocolDefaultUnchanged, true);
    assert.equal(result.temporaryRemoved, true);
});

test("smoke preserves scene failures and still checks protocol defaults if cleanup also fails", async (t) => {
    let reads = 0;
    await assert.rejects(
        runElectronSecuritySmoke({
            binary: stockRuntime(t),
            registrationReader: () => {
                reads++;
                return { unchanged: true };
            },
            spawnProcess(_file, _args, { env }) {
                fs.writeFileSync(
                    env.CFW_SECURITY_SMOKE_RESULT,
                    JSON.stringify({ ok: false, error: "fixed scene rejected" })
                );
                const child = Object.assign(new EventEmitter(), { exitCode: 0, signalCode: null, kill() {} });
                setImmediate(() => child.emit("exit", 0));
                return child;
            },
            removeTemporary(directory, options) {
                fs.rmSync(directory, options);
                throw Object.assign(Error("cleanup failure"), { code: "EPERM" });
            }
        }),
        (error) => /fixed scene rejected/.test(error.message) && /cleanup failed \(EPERM\)/.test(error.message)
    );
    assert.equal(reads, 2);
});

test("visible-start evidence does not suppress the first Windows production show", async (t) => {
    const result = await runElectronSecuritySmoke({
        binary: stockRuntime(t),
        environment: { CFW_ACCEPTANCE_EVIDENCE: "ignored-evidence" },
        registrationReader: () => ({ unchanged: true }),
        spawnProcess(_file, _args, options) {
            assert.equal(options.windowsHide, false);
            assert.ok(Number(options.env.CFW_SECURITY_SMOKE_LAUNCHED_AT) > 0);
            fs.writeFileSync(options.env.CFW_SECURITY_SMOKE_RESULT, JSON.stringify({ ok: true }));
            const child = Object.assign(new EventEmitter(), { exitCode: 0, signalCode: null, kill() {} });
            setImmediate(() => child.emit("exit", 0));
            return child;
        }
    });
    assert.equal(result.protocolDefaultUnchanged, true);
});
