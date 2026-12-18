# Troubleshoot startup without losing profiles

First open General and Profiles. Record whether the core is connected, whether
the expected profile is selected and what Service management reports. Each
observation answers a different question.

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
