param(
    [Parameter(Mandatory = $true)][ValidatePattern('^[0-9.]+$')][string]$IP,
    [Parameter(Mandatory = $true)][ValidatePattern('^[0-9.]+$')][string]$Subnet,
    [Parameter(Mandatory = $true)][ValidatePattern('^[0-9.]+$')][string]$Gateway,
    [switch]$Install,
    [switch]$Worker
)
$ErrorActionPreference = 'Stop'
. "$PSScriptRoot\tap_device_state.ps1"

function Stop-CfwOwnedProcess {
    param($Process, [string]$FailureCode = 'CFW_TAP_WORKER_STOP_UNCONFIRMED')
    try {
        if ($Process.HasExited) { return }
        $Process.Kill()
    } catch {
        # The owned child can exit after HasExited/WaitForExit but before Kill.
        # Suppress the exception only when this exact process is confirmed gone.
        try {
            $Process.Refresh()
            if ($Process.HasExited) { return }
        } catch { # An unreadable process state is still an unconfirmed stop.
        }
        throw [InvalidOperationException]::new($FailureCode)
    }
    if (-not $Process.WaitForExit(1000)) { throw [InvalidOperationException]::new($FailureCode) }
}

if (-not $Worker) {
    if ((Get-CfwTapState $IP $Subnet $Gateway).configured) { exit 0 }
    # Driver installation/UAC is outside this deadline. Only post-install
    # adapter configuration is bounded; never terminate an active installer.
    $startInfo = New-Object System.Diagnostics.ProcessStartInfo
    $startInfo.FileName = Join-Path $PSHOME 'powershell.exe'
    $startInfo.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $PSCommandPath + '" -IP ' + $IP + ' -Subnet ' + $Subnet + ' -Gateway ' + $Gateway + ' -Worker'
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.EnvironmentVariables.Remove('CFW_NEW_TAP_DEVICE')
    if ($Install) {
        $instance = & "$PSScriptRoot\tap_driver.ps1" -Action Install
        if (-not $instance) { throw 'No new TAP device was registered.' }
        $startInfo.EnvironmentVariables['CFW_NEW_TAP_DEVICE'] = $instance
    }
    $workerProcess = [System.Diagnostics.Process]::Start($startInfo)
    $finished = $workerProcess.WaitForExit(8000)
    # Completion is the verified adapter state, not a notification timeout or
    # the exit code of a wizard/netsh process. Preserve a successful result even
    # if the worker is slow to exit after committing the requested settings.
    $configured = (Get-CfwTapState $IP $Subnet $Gateway).configured
    if (-not $finished) {
        # This is our own worker and its descendants, never another adapter's
        # installer or a process selected by its executable name.
        $killInfo = New-Object System.Diagnostics.ProcessStartInfo
        $killInfo.FileName = "$env:SystemRoot\System32\taskkill.exe"
        $killInfo.Arguments = '/F /T /PID ' + $workerProcess.Id
        $killInfo.UseShellExecute = $false
        $killInfo.CreateNoWindow = $true
        $killProcess = [System.Diagnostics.Process]::Start($killInfo)
        if (-not $killProcess.WaitForExit(500)) {
            try { Stop-CfwOwnedProcess $killProcess 'CFW_TAP_TERMINATOR_STOP_UNCONFIRMED' }
            catch { # Worker termination below is authoritative even if taskkill itself races or is denied.
            }
        }
        Stop-CfwOwnedProcess $workerProcess
        if ($configured) { Write-Output 'CFW_TAP_CONFIGURED'; exit 0 }
        Write-Output 'CFW_TAP_SETUP_TIMEOUT: driver may be installed; adapter configuration is not complete.'
        exit 10
    }
    if ($configured) { Write-Output 'CFW_TAP_CONFIGURED'; exit 0 }
    if ($workerProcess.ExitCode -eq 0) { exit 1 }
    exit $workerProcess.ExitCode
}

$deviceName = 'cfw-tap'
$netsh = "$env:SystemRoot\System32\netsh.exe"
if ($env:CFW_NEW_TAP_DEVICE) {
    # Only claim the exact device registered by this installation. PnP can
    # finish after SetupAPI returns. The supervisor bounds the whole loop.
    do {
        $adapter = Get-CimInstance -ClassName Win32_NetworkAdapter -Filter "ServiceName='tap0901'" |
            Where-Object { $_.PNPDeviceID -eq $env:CFW_NEW_TAP_DEVICE } | Select-Object -First 1
        if ($adapter.NetConnectionID) {
            & $netsh interface set interface "name=$($adapter.NetConnectionID)" "newname=$deviceName"
            if ($LASTEXITCODE -eq 0) { break }
        }
        Start-Sleep -Milliseconds 150
    } while ($true)
} elseif (-not (Get-CfwTapState $IP $Subnet $Gateway).exists) {
    throw 'The cfw-tap device is unavailable for repair.'
}
& $netsh interface set interface "name=$deviceName" admin=enabled
# netsh reports an error for an already enabled adapter; IP configuration below
# is authoritative and must succeed before the script can report success.
& $netsh interface ipv4 set address "name=$deviceName" source=static "address=$IP" "mask=$Subnet" "gateway=$Gateway"
if ($LASTEXITCODE -ne 0) { throw 'Could not configure the TAP address.' }
& $netsh interface ipv4 set dnsservers "name=$deviceName" source=static "address=$IP" validate=no
if ($LASTEXITCODE -ne 0) { throw 'Could not configure TAP DNS.' }
& $netsh interface ipv4 set interface "interface=$deviceName" metric=1
if ($LASTEXITCODE -ne 0) { throw 'Could not configure the TAP metric.' }
Write-Output 'TAP network device added and configured successfully.'
exit 0
