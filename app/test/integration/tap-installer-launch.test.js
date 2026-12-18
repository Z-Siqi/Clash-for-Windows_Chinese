"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const childProcess = require("node:child_process");
const { createTunRuntime } = require("../../main/src/main/features/tun/tun-runtime");

test(
    "TAP setup launches the pinned driver installer through real cmd and waits for it before configuration",
    {
        skip: process.platform !== "win32" ? "requires Windows cmd, PowerShell and .NET" : false
    },
    async (t) => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-tap-launch-"));
        t.after(() => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }));
        const filesPath = path.join(directory, "Program Files & 中文", "files");
        const folder = path.join(filesPath, "win", "common", "tun2socks");
        fs.mkdirSync(path.join(folder, "tap-9.27.0"), { recursive: true });
        fs.writeFileSync(path.join(folder, "tap-9.27.0/OemVista.inf"), "fixture");
        const productionScript = path.resolve(
            __dirname,
            "../../build/native/win-x64/static/files/win/common/tun2socks/add_tap_device.bat"
        );
        fs.copyFileSync(productionScript, path.join(folder, "add_tap_device.bat"));
        const scripts = path.dirname(productionScript);
        // Run the production installer entry and supervisor. Compile the interop
        // declarations but substitute all device reads, registration and writes.
        const driver = fs.readFileSync(path.join(scripts, "tap_driver.ps1"), "utf8");
        const definitions = driver.match(/Add-Type -TypeDefinition @'[\s\S]*?\r?\n'@/)[0];
        fs.writeFileSync(
            path.join(folder, "tap_driver.ps1"),
            `param([string]$Action)
$ErrorActionPreference = 'Stop'
${definitions}
if ($Action -ne 'Install') { throw 'Unexpected driver operation' }
[IO.File]::AppendAllText($env:CFW_TEST_TAP_TRACE, "installer-start" + [char]10)
Start-Sleep -Milliseconds 200
[IO.File]::AppendAllText($env:CFW_TEST_TAP_TRACE, "installer-exit" + [char]10)
'fixture-device'
`
        );
        fs.writeFileSync(
            path.join(folder, "tap_device_state.ps1"),
            "function Get-CfwTapState { return @{configured = (Test-Path $env:CFW_TEST_TAP_TRACE) -and [IO.File]::ReadAllText($env:CFW_TEST_TAP_TRACE).Contains('configure')} }"
        );
        const configure = fs.readFileSync(path.join(scripts, "configure_tap_device.ps1"), "utf8");
        const marker = "$deviceName = 'cfw-tap'";
        assert.equal(configure.split(marker).length, 2);
        fs.writeFileSync(
            path.join(folder, "configure_tap_device.ps1"),
            configure.split(marker)[0] +
                `
if ($env:CFW_TEST_TAP_SCENARIO -eq 'repair') {
    if ($env:CFW_NEW_TAP_DEVICE) { exit 2 }
} elseif ($env:CFW_NEW_TAP_DEVICE -ne 'fixture-device') { exit 3 }
[IO.File]::AppendAllText($env:CFW_TEST_TAP_TRACE, "configure" + [char]10)
exit 0
`
        );

        for (const scenario of ["missing", "repair", "elevated-boundary"]) {
            await t.test(scenario, async () => {
                const trace = path.join(directory, `${scenario}.txt`);
                const env = {
                    ...process.env,
                    CFW_TEST_TAP_TRACE: trace,
                    CFW_TEST_TAP_SCENARIO: scenario
                };
                delete env.NoDefaultCurrentDirectoryInExePath;
                let elevationCalls = 0;
                let batchFailure = "";
                // Cold PowerShell and .NET startup can exceed five seconds on CI.
                // Keep the fixture bounded while retaining the process-order check.
                const runBatch = (command, callback) =>
                    childProcess.exec(
                        command,
                        { env, cwd: folder, windowsHide: true, timeout: 30000 },
                        (error, stdout, stderr) => {
                            if (error)
                                batchFailure = `code=${String(error.code)} killed=${Boolean(error.killed)} signal=${String(error.signal)}`;
                            callback(error, stdout, stderr);
                        }
                    );
                const runtime = createTunRuntime({
                    path,
                    platform: "win32",
                    arch: "x64",
                    filesPath,
                    readTapState: async () => ({
                        exists: scenario === "repair" || fs.existsSync(trace),
                        configured: fs.existsSync(trace) && fs.readFileSync(trace, "utf8").includes("configure\n")
                    }),
                    childProcess: {
                        execFile(file, args, options, callback) {
                            assert.equal(file, "net");
                            assert.deepEqual(args, ["session"]);
                            callback(scenario === "elevated-boundary" ? Error("not elevated") : null, "");
                        },
                        exec(command, _options, callback) {
                            return runBatch(command, callback);
                        }
                    },
                    sudoExec(command, _options, callback) {
                        elevationCalls++;
                        return runBatch(command, callback);
                    }
                });
                const installed = await runtime.setupTapDevice();
                assert.equal(
                    installed,
                    true,
                    `fixture batch failed: ${batchFailure || "no process error"}; trace present=${fs.existsSync(trace)}`
                );
                assert.equal(
                    fs.readFileSync(trace, "utf8"),
                    scenario === "repair" ? "configure\n" : "installer-start\ninstaller-exit\nconfigure\n"
                );
                assert.equal(elevationCalls, scenario === "elevated-boundary" ? 1 : 0);
            });
        }
    }
);
