# Troubleshoot startup without losing profiles

If a security dialog appears before the dashboard opens, see
[Retry or exit safely](local-runtime.md#controlled-source-smoke).

When the dashboard opens, check General and Profiles. Record whether the core
is connected, whether the expected profile is selected and what Service
management reports. Each observation answers a different question.

## Connected, but the profile list looks wrong

The core can start with its base configuration while the application recovers
the profile index. A connected indicator alone does not establish which rules
are active. Check the selected profile before relying on its routing policy.

1. Use the recovery notice to open the profiles directory. Keep a private copy
   of the folder, including hidden files, before manually restoring anything.
   These files may contain subscription credentials.
2. Look for the expected local YAML files. The application preserves the invalid
   index in a separate `list.corrupt-*.yml` file and checks the last validated
   backup, `.list.yml.valid`. An unreadable index due to permissions or an I/O
   error is left in place. Correct the access problem before retrying.
3. If no usable index survived, the application lists recoverable local files
   by filename. It leaves the selection empty. Inspect the contents locally
   and deliberately select the intended file. Restore missing subscriptions
   from a trusted backup or from the provider. The local rules alone cannot
   reconstruct a subscription URL, update schedule or original selection.
4. Check the selected profile and the active port after reopening the application.
   If an edit fails to save, resolve the storage problem before repeating it.

Keep a damaged index private. Sharing it can expose data even when a YAML parser
rejects the file. A useful defect report includes the file size, the displayed
recovery message, whether a backup existed and whether the selection survived
a restart.

## Profiles reports a proxy choice it could not restore

Open **Proxies** and check the named groups. If a provider is still loading,
wait for it to refresh, then use **Profiles → Check choices**. This reads the
current selections without applying the profile or changing your preferences.
A selection removed from a static group can clear once both the accepted
configuration and the core's list confirm the removal.

To replace a saved choice, select the desired node in that group in **Proxies**.
You can select the current node again. The tray can also switch nodes, but it
doesn't report a rejected switch. Reopen **Proxies** to verify the selected
node and use **Profiles → Check choices** if a warning remains. If the app
reports a save problem, check write access to the profiles directory and
select the node again. Checking the live choices alone cannot confirm a save.

## The core did not confirm the startup profile

After a lost reply, the app can retry the same verified saved profile up to
three times, including after wake. You can leave Profiles while this runs.
If the warning remains, check the connection and the file shown as **Next
startup**. A later rejection cannot rule out an earlier successful write.
Use **Apply saved profile** only if that is the configuration you want.

If you want to turn TUN off and its switch is on, try **General → TUN Mode**
once the core connects. The app checks the original startup profile before
submitting it with TUN disabled. If the switch is already off under a Wi-Fi
rule, check the profile and Mixin for TUN settings. Review the **Next startup**
selection before choosing **Profiles → Apply saved profile**. Reapplying can
run scripts again or enable TUN if the active settings still request it.

If a different file is intended, select it explicitly in Profiles. A later
connection or a successful status read cannot establish which profile the
core accepted after a reply was lost.

## The TUN switch is on but traffic bypasses it

1. Open **General** and use the configuration icon in the **Clash Core**
   row. Compare the switch, submitted configuration and reported TUN state.
   If Mixin disabled TUN, review its `tun` section.
2. If the submitted configuration enables TUN but the core reports it off,
   check the core log for an adapter error and verify the core's permissions.
   On Windows, check which process [Service Mode](#service-mode-is-installed-but-the-core-runs-locally)
   manages. A connected controller or installed helper alone cannot confirm TUN.
3. If the report is unconfirmed, the read may have failed or the core may
   omit this field. Even when the core reports TUN on, check the operating
   system's virtual adapter and the route for the affected destination.

## Service Mode is installed, but the core runs locally

Open **General → Service Mode → Manage**. Read the installation status, helper
reachability and current core mode separately.

| Observation | Next step |
| --- | --- |
| Installed and reachable, local core | Use **Retry** to request managed startup. Check the resulting core mode. A successful helper health check alone only shows that it can answer. |
| Installed but unreachable | Retry after the helper has had time to start. If the problem persists, record the diagnostic code. Use **Update** when the installation needs repair or an older helper needs the current protocol support. |
| Launch or stop unconfirmed | Wait for the pending operation to settle. Avoid manually starting another core on the same ports. Report a persistent unconfirmed state with its diagnostic code. |
| Managed core, application still disconnected | Check controller readiness and port errors separately. Reinstalling a healthy helper will not repair a damaged profile index. |

A slow response can arrive after a start request times out. The host checks
ownership before starting a replacement. The Windows helper update adds launch
identity checks to distinguish the requested core from another process already
listening on the same port. Existing installations need an explicit update to
obtain that helper behavior.

For a reproducible report include the application version, platform and CPU,
chosen core, installation method, the three observed states, elapsed time and
the safe diagnostic code. Omit request headers, controller credentials, full
configuration files and subscription URLs. See the [runtime invariants](../architecture/invariants.md)
and [isolated tests](testing.md) for the corresponding developer checks.
