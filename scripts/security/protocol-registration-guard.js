"use strict";

const { spawnSync } = require("node:child_process");

function readProtocolRegistration({ platform = process.platform, run = spawnSync } = {}) {
    if (platform !== "win32") return { platform, applicable: false };
    // Hash default values inside the read-only PowerShell process. Neither the
    // command nor user paths are printed, saved, or returned to GUI diagnostics.
    const script = `
        $ErrorActionPreference = 'Stop'
        $rows = foreach ($view in @([Microsoft.Win32.RegistryView]::Registry64, [Microsoft.Win32.RegistryView]::Registry32)) {
            $base = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser, $view)
            $key = $base.OpenSubKey('Software\\Classes\\clash\\shell\\open\\command', $false)
            $value = if ($null -ne $key) { $key.GetValue('', $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames) } else { $null }
            $digest = if ($null -ne $value) {
                $sha = [System.Security.Cryptography.SHA256]::Create()
                try { [Convert]::ToBase64String($sha.ComputeHash([System.Text.Encoding]::UTF8.GetBytes([string]$value))) } finally { $sha.Dispose() }
            } else { $null }
            [pscustomobject]@{ view = $view.ToString(); keyPresent = $null -ne $key; defaultPresent = $null -ne $value; digest = $digest }
            if ($null -ne $key) { $key.Dispose() }; $base.Dispose()
        }
        $rows | ConvertTo-Json -Compress
    `;
    const result = run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
        encoding: "utf8",
        windowsHide: true
    });
    if (result.status !== 0)
        throw new Error("Could not read the current-user protocol registration guard; GUI launch refused");
    const rows = JSON.parse(result.stdout);
    if (
        !Array.isArray(rows) ||
        rows.length !== 2 ||
        rows.some(
            (row, index) =>
                row.view !== ["Registry64", "Registry32"][index] ||
                typeof row.keyPresent !== "boolean" ||
                typeof row.defaultPresent !== "boolean" ||
                (row.defaultPresent && typeof row.digest !== "string")
        )
    ) {
        throw new Error("Incomplete protocol registration guard; GUI launch refused");
    }
    return { platform, applicable: true, rows };
}

function assertProtocolRegistrationUnchanged(before, after) {
    if (JSON.stringify(before) !== JSON.stringify(after)) {
        throw new Error(
            "Current-user clash protocol default changed during the isolated Electron run; no restoration attempted"
        );
    }
    return true;
}

module.exports = { readProtocolRegistration, assertProtocolRegistrationUnchanged };
