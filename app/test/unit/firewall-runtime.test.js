"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");

const root = path.resolve(__dirname, "../../..");
const { createFirewallRuntime } = require(path.join(root, "app/main/src/main/features/network/firewall-runtime"));

const decode = (command) => Buffer.from(command.split("-EncodedCommand ")[1], "base64").toString("utf16le");

async function run() {
    const calls = [];
    let installed = false;
    const runtime = createFirewallRuntime({
        isWindows: () => true,
        exec: (command, options, callback) => {
            calls.push({ elevated: false, command, options, script: decode(command) });
            callback(null, installed ? "True" : "False", "");
        },
        sudoExec: (command, options, callback) => {
            const script = decode(command);
            calls.push({ elevated: true, command, options, script });
            if (script.includes("New-NetFirewallRule")) installed = true;
            if (script.includes("Remove-NetFirewallRule") && !script.includes("New-NetFirewallRule")) installed = false;
            callback(null, "", "");
        },
        getBinaryPath: () => "C:\\Program Files\\CFW's build\\mihomo-windows-amd64.exe",
        realpath: async (value) => value
    });

    assert.equal(await runtime.status(), false);
    assert.equal(await runtime.add(), true);
    assert.equal(await runtime.remove(), true);
    assert.match(calls[1].command, /-EncodedCommand [A-Za-z0-9+/=]+$/);
    assert.match(calls[1].script, /mihomo-windows-amd64\.exe/);
    assert.match(calls[1].script, /CFW''s build/);
    assert.match(calls[1].script, /New-NetFirewallRule/);
    assert.match(calls[1].script, /-Profile Private,Public -Description/);
    assert.match(calls[1].script, /\$ErrorActionPreference = 'Stop'/);
    assert.equal(/\n\s*-[A-Za-z]/.test(calls[1].script), false);
    assert.equal(calls[1].script.includes('powershell.exe -Command "'), false);

    console.log("firewall runtime smoke: PASS");
}

run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});

require("node:test").test(
    "firewall status failures expose a stable diagnostic without native command output",
    async (t) => {
        const failures = [];
        const { applicationConsole } = require("../../main/src/main/core/native/application-console");
        t.mock.method(console, "error", () => assert.fail("Unexpected direct console write"));
        t.mock.method(applicationConsole, "error", (...args) => failures.push(args));
        const runtime = createFirewallRuntime({
            isWindows: () => true,
            getBinaryPath: () => "/packaged/core",
            realpath: async (value) => value,
            exec(_command, _options, callback) {
                callback(Error("private native state"), "private output", "private stderr");
            },
            sudoExec() {
                assert.fail("status cannot request elevation");
            }
        });
        assert.equal(await runtime.status(), false);
        assert.deepEqual(failures, [["CFW_FIREWALL_STATUS_FAILED"]]);
    }
);
