"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFile } = require("node:child_process");

test(
    "Windows TAP supervisor verifies completion independently of worker exit status or deadline",
    {
        skip: process.platform !== "win32" ? "requires Windows PowerShell and taskkill" : false
    },
    async (t) => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-tap-watchdog-"));
        t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
        const source = fs.readFileSync(
            path.resolve(
                __dirname,
                "../../build/native/win-x64/static/files/win/common/tun2socks/configure_tap_device.ps1"
            ),
            "utf8"
        );
        const marker = "$deviceName = 'cfw-tap'";
        assert.equal(source.split(marker).length, 2);
        for (const scenario of ["stalled-incomplete", "stalled-complete", "failed-complete", "success-incomplete"]) {
            await t.test(scenario, async () => {
                const script = path.join(directory, "watchdog.ps1");
                // Only the OS state reader and worker's native writes are fakes.
                // The production supervisor runs unchanged, without touching a real adapter.
                fs.writeFileSync(
                    path.join(directory, "tap_device_state.ps1"),
                    `$script:reads = 0
function Get-CfwTapState {
    $script:reads++
    if ($script:reads -eq 1) {
        $script:timer = [System.Diagnostics.Stopwatch]::StartNew()
    } else {
        [Console]::WriteLine("STATE_CHECK_MS=" + $script:timer.ElapsedMilliseconds)
    }
    return @{ configured = ${scenario.endsWith("-complete") ? "$script:reads -gt 1" : "$false"} }
}
`
                );
                fs.writeFileSync(
                    script,
                    source.slice(0, source.indexOf(marker)) +
                        (scenario.startsWith("stalled")
                            ? "Start-Sleep -Seconds 45\nexit 0\n"
                            : `exit ${scenario.startsWith("failed") ? 1 : 0}\n`)
                );
                // Bound the whole process separately from the interval between
                // state checks. Cold PowerShell startup is outside the watchdog.
                const result = await new Promise((resolve) =>
                    execFile(
                        "powershell.exe",
                        [
                            "-NoProfile",
                            "-NonInteractive",
                            "-ExecutionPolicy",
                            "Bypass",
                            "-File",
                            script,
                            "-IP",
                            "10.0.0.1",
                            "-Subnet",
                            "255.255.255.0",
                            "-Gateway",
                            "10.0.0.0"
                        ],
                        { windowsHide: true, timeout: 30000 },
                        (error, stdout, stderr) => resolve({ error, stdout, stderr })
                    )
                );
                assert.ok(!result.error?.killed, "PowerShell supervisor exceeded the process timeout");
                if (scenario.endsWith("-complete")) {
                    assert.equal(result.error, null, result.stderr);
                    assert.match(result.stdout, /CFW_TAP_CONFIGURED/);
                } else {
                    assert.equal(result.error?.code, scenario.startsWith("stalled") ? 10 : 1, result.stderr);
                    if (scenario.startsWith("stalled")) assert.match(result.stdout, /CFW_TAP_SETUP_TIMEOUT/);
                }
                if (scenario.startsWith("stalled")) {
                    const elapsed = Number(/STATE_CHECK_MS=(\d+)/.exec(result.stdout)?.[1]);
                    assert.ok(elapsed >= 8000 && elapsed < 14000, `watchdog finished after ${elapsed} ms`);
                }
            });
        }
    }
);

test(
    "Windows TAP cleanup accepts only confirmed exited races and rejects a live unkillable worker",
    {
        skip: process.platform !== "win32" ? "requires Windows PowerShell" : false
    },
    async (t) => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-tap-stop-race-"));
        t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
        const source = fs.readFileSync(
            path.resolve(
                __dirname,
                "../../build/native/win-x64/static/files/win/common/tun2socks/configure_tap_device.ps1"
            ),
            "utf8"
        );
        const armSource = fs.readFileSync(
            path.resolve(
                __dirname,
                "../../build/native/win-arm64/static/files/win/common/tun2socks/configure_tap_device.ps1"
            ),
            "utf8"
        );
        assert.equal(armSource, source);
        fs.writeFileSync(path.join(directory, "tap_device_state.ps1"), "");
        const script = path.join(directory, "stop-race.ps1");
        fs.writeFileSync(
            script,
            source.slice(0, source.indexOf("if (-not $Worker) {")) +
                `
foreach ($scenario in @('already-exited', 'exited-during-kill', 'denied-after-exit', 'still-alive-denied', 'still-alive-timeout')) {
    $fake = [pscustomobject]@{ HasExited = ($scenario -eq 'already-exited'); Kills = 0; Scenario = $scenario }
    $fake | Add-Member -MemberType ScriptMethod -Name Refresh -Value { }
    $fake | Add-Member -MemberType ScriptMethod -Name WaitForExit -Value { param($timeout); return $this.HasExited }
    $fake | Add-Member -MemberType ScriptMethod -Name Kill -Value {
        $this.Kills++
        if ($this.Scenario -eq 'exited-during-kill') { $this.HasExited = $true; throw [InvalidOperationException]::new('synthetic exited') }
        if ($this.Scenario -eq 'denied-after-exit') { $this.HasExited = $true; throw [UnauthorizedAccessException]::new('synthetic denied') }
        if ($this.Scenario -eq 'still-alive-denied') { throw [UnauthorizedAccessException]::new('synthetic denied') }
    }
    $failed = $false
    try { Stop-CfwOwnedProcess $fake } catch {
        $failed = $true
        if ($_.Exception.Message -notmatch 'CFW_TAP_WORKER_STOP_UNCONFIRMED') { throw }
    }
    if ($failed -ne $scenario.StartsWith('still-alive')) { throw ('wrong cleanup outcome: ' + $scenario) }
    if ($scenario -eq 'already-exited' -and $fake.Kills -ne 0) { throw 'already-exited process was killed' }
}
Write-Output 'CFW_TAP_STOP_RACES_VERIFIED'
`
        );
        const result = await new Promise((resolve) =>
            execFile(
                "powershell.exe",
                [
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                    script,
                    "-IP",
                    "10.0.0.1",
                    "-Subnet",
                    "255.255.255.0",
                    "-Gateway",
                    "10.0.0.0"
                ],
                { windowsHide: true, timeout: 10000 },
                (error, stdout, stderr) => resolve({ error, stdout, stderr })
            )
        );
        assert.equal(result.error, null, result.stderr);
        assert.match(result.stdout, /CFW_TAP_STOP_RACES_VERIFIED/);
    }
);
