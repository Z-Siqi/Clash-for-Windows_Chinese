# Electron architecture

## Where does my change run?

Start with the part the user can see. A dashboard button belongs to Vue. If the
button needs a file, a service or a network operation on the core, follow the
request to the main process. A working button can still report stale state if
the window closed or the user switched cores before the answer came back.

```mermaid
flowchart LR
    subgraph Window["Dashboard window"]
        Page["Page world"]
        View["Vue and preload in isolated world 999"]
        DOM["Shared DOM"]
        Page --- DOM
        View --- DOM
    end
    View <-->|"Named IPC"| Host["Electron main process"]
    View <-->|"Rows and filters"| Browser["Connections worker"]
    Host <-->|"Parse or run a saved script"| Utility["Utility workers"]
    Host <-->|"Read or replace"| Disk["Settings and profiles"]
    Host <-->|"Authenticated controller requests"| Core["Clash or Mihomo"]
    Host -->|"Managed startup"| Helper["Service helper"]
    Helper -->|"Start approved core"| Core
    Host -->|"Local startup"| Core
```

The two worlds see the same document but have separate JavaScript globals.
The page cannot call the preload's private IPC objects. When debugging a click,
inspect the Vue code in the isolated world. When debugging a rejected request,
inspect the sender and argument checks in the host. For a slow import, follow
the worker job and its deadline. These are three different failure points.

For a concrete example, [trace a manual mixed-port change](#trace-a-manual-mixed-port-change).

## Glossary

| Term | What to look for |
| --- | --- |
| Entry or composition | The code that connects a page or service to the objects it needs. Start here to find which implementation runs. |
| Feature | The folder responsible for one user operation or group of related operations, such as Profiles. |
| Adapter | A small piece of code that translates between an external interface such as Electron and application methods. |
| Capability | A specific operation a caller may request. Reading a known log is one example. |
| IPC | Messages between processes. A channel names the operation. The host checks who sent the message and what it contains. |
| Controller | The core's authenticated local API. Its port and the proxy port serve different clients. |
| Service helper | A separately installed process that can start an approved core. A reachable helper can be idle. |
| Profile index | The list of available profiles, their metadata and selection. The individual YAML files can survive a damaged index. |
| Generated asset | A build output. Edit its source under `app/main/src` or `app/main/static` and rebuild. |

## Trace a manual mixed-port change

Suppose a user selects port 7891 in General. The value appears to change, but
the next launch uses a random port. Follow the value across these boundaries.
Paths below are relative to `app/main/src`.

1. Find `handleEditMixedPort` in `renderer/features/clash-core/general-page.template.html`.
   Clicking the port number opens the editor. The adjacent terminal icon
   calls `openCmdWithProxy`, which can copy a command via `copyProxyCommands`.
   `general-configuration-actions.js` validates the number again after the
   dialog returns, before taking the lock or calling `general-config-controller.js`.
2. Check `shared/core/network/tcp-port.js` and `manual-mixed-port.js`. A manual
   choice must be an integer from 1 through 65535. Zero has a separate meaning
   in core status and cannot be entered as a port.
3. Follow the availability check through `main/features/network/register-port-ipc.js`
   to `main/core/network/mixed-port-availability.js`. Another process may take
   the port between this check and the core binding it.
4. Follow the core request from `renderer/core/native/clash-api-client.js` to
   `main/entry/register-clash-api-ipc.js`. The operation is defined in
   `shared/core/network/clash-api.js`. Check the active port returned by the
   core before reporting success.
5. Verify both the saved port and the random-port preference. A successful
   manual choice must disable random selection on restart. Inspect the host
   persistence path in `main/entry/register-repository-ipc.js` and the
   repositories under `shared/features/settings/`. Reopen with the same
   temporary data directory to catch a value that survived only in memory.

Start with `app/test/unit/general-page-options.test.js`. It exercises the
page action even when the dialog passes back an invalid value. See
`manual-mixed-port.test.js`, `mixed-port-availability.test.js` and
`mixed-port-recovery.test.js` for the lower-level checks. Under
`app/test/integration/`, `general-page.test.js` tests the controls and
`mixed-port-persistence.test.js` checks the files. Include an occupied port
and a rejected change. See the [runtime invariants](invariants.md) for both cores.

## Runtime model

Only the process that acquires the single-instance lock attempts to register
the `clash://` protocol handler. An ordinary launch may therefore change the
system default. Automated desktop acceptance replaces this Electron API before
loading the application entry. Ready and activate share the same pending
dashboard creation, while a later activation can reopen a closed dashboard.

Authored CommonJS modules live outside generated output in `app/main/src`:

| Directory | Runtime responsibility |
| --- | --- |
| `main/` | Electron lifecycle, native capabilities, authorized IPC and composition |
| `preload/` | Standalone sandboxed dashboard and auxiliary-window adapters |
| `renderer/` | Vue 3 runtime-only pages, Vue Router 4, Vuex 4, semantic IPC clients and composition |
| `shared/` | Policy and infrastructure actually reused across processes |
| `workers/browser/` | Dedicated connection indexing/filtering worker |
| `workers/utility/` | Profile parser and explicitly enabled user-script execution |

`main/index.js` delegates to `main/entry/start-application.js`; `renderer/index.js`
starts `renderer/entry/start-renderer.js`. Domain behavior belongs to a named
feature. Entries compose dependencies without numeric webpack tables or loaders.

The dashboard keeps `sandbox: true`, `nodeIntegration: false`,
`contextIsolation: true` and normal Chromium web security. Its preload requires
only Electron and keeps IPC private to isolated world 999. On every document,
the preload checks that the page cannot access Node or the private host and
that the isolated world rejects dynamic code. The main process waits for that
document's confirmation and verifies renderer, worker, stylesheet and HTML hashes
before authorizing dashboard IPC and loading the local Monaco and browser bundles.
A full navigation or renderer exit retires that authorization. Hash routes keep
the same document. Native transports and operating-system
operations stay in the host. Download parsers and user scripts run in utility
workers. The renderer also parses local YAML when applying a profile.

## Module layers and asset layout

Process modules may import their own process or `shared`, never a sibling
process. Browser workers are separate from utility workers. `core/` modules may
use core infrastructure, never features or entries. A feature may use its own
capability (including that feature's shared policy) and core modules; cross-feature
composition belongs under `main/entry` or `renderer/entry`. Electron objects,
filesystem operations and native services are injected into behavior factories.
Architecture tests enforce both process and feature direction.

`shared` is not a dumping ground for host code. It contains cross-process policy,
protocols and infrastructure without Electron or Vue dependencies. Browser
compilation additionally rejects Node built-ins and checks its actual input graph.

`scripts/build/build-renderer.js` assembles browser HTML, JS, worker, styles,
fonts and relative `static/imgs` assets under `app/build/generated/renderer`.
Monaco has its own generated sibling directory. `CFW_BUILD_ROOT` relocates these
outputs for isolated builds. `app/main/static` remains the single authored owner
of UI images and native tray assets. Packaged native assets live outside ASAR
under `resources/static`; browser copies remain beside generated HTML so existing
relative URLs work without weakening CSP or using a base tag.

`main/entry/resolve-runtime-paths.js` supplies explicit dashboard, generated,
preload, static and utility-worker paths. Development uses generated build assets;
packages place them under `app.asar/generated`. Packages retain authored main,
preload, shared and utility modules and declared runtime dependencies, excluding
unbundled browser sources and legacy `dist` aliases. The normal package manifest
starts `src/main/index.js` in both unpacked and ASAR configurations.

Connections snapshots are parsed, indexed, sorted and filtered in
`workers/browser/connections-worker.js`; the renderer forwards bounded pending
updates and receives visible rows/filter labels, totals and selected detail. The
full dataset stays outside Vue observation. A retained Connections page
keeps its paused snapshot. Its page lifecycle owns stream and worker cleanup.
The Home shell releases IPC listeners, keyboard bindings and timers on
unmount through `renderer/features/home/event-subscriptions.js`.
Monaco editors retain their opaque editor handles and dispose them on unmount.

## Localization

`shared/core/i18n/` owns the packaged i18next catalogs for `zh-CN` and `en-US`. Existing
settings retain their numeric language values (`0` and `1`). Renderer consumers
share a translator that reads the observable language selection on each call;
existing page methods are thin adapters to the catalog keys. Utility workers use
fixed translators so concurrent downloads cannot change the renderer's locale.

Until an explicit preference is saved, startup uses the first operating-system
UI language: Chinese selects Simplified Chinese; English and all unsupported
languages select English. This automatic choice is not persisted, so later
system-language changes remain effective. Saved profile and cache choices take
precedence over the system default.

Language selection updates the current Vue application and notifies the tray
without reloading the window or restarting the proxy core. Sidebar entries and
saved ordering use route paths; legacy ordering stored as either language's titles
is still understood. Translated component labels belong in render functions or
computed properties, rather than initial component data. Caller-supplied dialog
content remains the caller's text.

## Applying a profile and refreshing pages

Follow the selected **file**, the **running configuration** and the **next
startup selection** separately. The list position is only a view into the
current order. Paths in the first three steps are relative to `renderer/features/`.

1. A click in `profiles/profiles-page.template.html` reaches
   `profiles/profile-selection-controller.js`. The controller captures the
   requested file before asynchronous work. Home owns the operation lock
   and exposes only current capabilities to the page.
2. `profiles/profile-application-session.js` orders core writes and recovery.
   `profiles/profile-target.js` checks the directory, file, source, controller
   and core generation. A newer action can retire pending work but cannot
   recall a request already sent.
3. `profiles/profile-application.js` tracks submission and the core response.
   A 204 acknowledges the submitted payload. The session saves a manual
   startup choice only after the required effects succeed, while the explicit
   selection is still current and the source and contents can be verified.
   A refresh-only request never selects a new startup file. Optional group
   restoration can leave a warning even when the selection succeeds.
   `application-state/profiles-state-controller.js` serializes list writes.
   `profile-state-transitions.js` computes list edits.
4. `renderer/core/native/profile-download-client.js` sends the request to
   the main process. For subscription downloads, direct and proxied requests
   may return HTTP errors as responses. In `workers/utility/features/profiles/`,
   `profile-download-plan.js` checks for HTTP 200 before parsing.
   `main/features/profiles/profile-download-commit.js` handles publication.
   HTTP failure leaves no file writes. A merge conflict has its own rules.
   Use `shared/core/network/profile-download-failure.js` to reconstruct safe
   messages from known codes and valid status values. The downloaded
   content, metadata and application outcome can differ. A late result
   for the same URL cannot prove which bytes were applied. Automatic
   refresh uses `profileRefreshTarget` in
   `shared/core/network/profile-refresh-state.js` to distinguish a pending
   explicit choice from a running file whose startup choice was never saved.

For local files, `profiles/prepare-profile.js` requires a YAML mapping.
An empty mapping (`{}`) passes this check. Blank documents, comments alone,
scalars and lists fail before the core request (`not-submitted`). In the
session's final decision, a failed attempt can keep the previous running
identity only while the previously accepted source is still verifiable.
Rejecting another file does not settle an earlier startup save. A lost core
reply can leave the running state unknown. If a required effect fails after
acceptance, check the actual recovery result before assuming the old file runs.

When the active request targets the saved startup entry and loses its reply,
`profiles/profile-application.js` can send the same prepared configuration up
to three more times. `ProfileTarget` checks the session, controller, switches,
saved selection, preferences and file contents before each attempt and after
acknowledgement. An enabled JavaScript Mixin must still match its saved source.
The app reuses its output without running the script again. A rejected first
request, cancellation, superseding action or unverifiable input stops recovery.
An HTTP 401 or 403 also stops further submissions. A rejection after a lost
reply remains visible alongside the uncertainty about the earlier request.
Startup TUN recovery and Wi-Fi correction keep their own rules. Once attempts
are exhausted, reconnecting or visiting Profiles cannot restart them. The user
can inspect the selected file and explicitly choose **Apply saved profile**.

The running file can differ from the next startup file. An unconfirmed write
requires a verified read before asserting the startup choice. For a known
failed save, the save-only action rechecks the running file and retries just
the selection. It does not rerun scripts or reapply the profile.

A current card identifies the last accepted file. `runningTime` holds the
entry's `time` (its filename). It cannot certify the latest bytes after an
external edit. The Profiles view can close before a file event arrives.
On entry, including the first visit after startup, `recheckRunningProfile`
checks the accepted source when a running file is known and no application
is in progress. If the source changed or cannot be read, the current
session marks the running state unknown and asks the user to check the file.
This check never applies a file, reruns scripts or saves a startup choice.
To apply current disk contents, explicitly select the intended file and
check the result.

When a file event or a completed download overlaps a refresh, the Profiles
session waits for the pending result before comparing the file. A network
event can interrupt preparation or network effects earlier. It checks both
the source and the effective interface. Matching inputs share the in-flight
apply. A changed input cannot authorize a retry after a lost controller reply.
If the first PUT succeeded but the replacement was rejected, the session can
still identify the accepted file. Incomplete effects do not authorize a TAP
restart, rollback or save-only retry. A subsequent refresh targets that file
even if the next startup selection is different.

Profile and proxy-provider refresh counters serve different consumers.
Provider updates can refresh retained proxy pages independently. A late
fetch must not replace a newer snapshot. Proxy-group preferences live in
`renderer/features/profiles/proxy-group-preferences.js`, separate from the startup choice.
Proxies and the tray identify the group and node the user selected. A save
checks that choice against the same core and updates the matching profile.
Keep the saved preferences for other groups, even when the core is using
fallback nodes. A later explicit selection can resolve an interrupted save
for that group once both the live choice and the published list agree.
The read-only check in Profiles can resolve a restoration warning without
writing the list. It cannot resolve a separate save failure.
Exercise [switch races](../../app/test/integration/profile-switch-races.test.js)
and [group preferences](../../app/test/unit/proxy-group-preferences.test.js)
when changing these paths.

## Core startup and ownership

Native network enumeration, local core lifecycle, controller REST operations and
WebSocket subscriptions are owned by the main process. Renderer clients use named
IPC operations; callers cannot supply controller endpoints, transport overrides,
core executable paths or process IDs. These handlers authorize the dashboard's
main frame. Core startup resolves the packaged binary locally and accepts only
the standard or portable application data directory.

If the initial readiness wait expires, Home keeps polling. A late connection
can finish loading the profile list and start the remaining background tasks
once, without launching another core or overriding a manual selection.

The renderer's semantic controller client owns request activity and cancellation;
Home publishes controller port and secret changes without creating a second HTTP
client. The main controller registry owns its HTTP/HTTPS agent pair, reuses it for
unchanged connection details and retires it when credentials or the port change.
Controller requests disable environment proxies and redirects. GeoIP and utility
profile downloads use separate request-owned agents, released after the buffered
body settles. GeoIP also enforces a whole-request deadline and decoded-body limits
before atomic database replacement; interrupted downloads are never retried or
committed as partial data.

`main/features/clash-core/clash-core-lifecycle.js` serializes native starts,
replacements and stops. `LocalCoreProcess` owns the child handle and drains both
output pipes before log cleanup. The lifecycle keeps the selected Service Mode
binary identity after an acknowledged start and provides it to firewall policy.
A lightweight quit can preserve an owned service process. Normal application
shutdown waits for cleanup through `register-core-shutdown.js`. The renderer
receives a request ID with readiness and log events so a previous start cannot
overwrite the current dashboard state.

For fallback, check `main/features/clash-core/managed-core-session.js`
before following `renderer/features/home/core-run-controller.js` back to
local startup. Failed helper health checks before sending a launch can
request fallback. A timeout after dispatch requires reconciliation and
confirmed termination before another start. Home checks that the request
is still current.

The main process restores dashboard bounds asynchronously before showing the
window. Only rectangles with a reachable title bar are reused. Window changes
are serialized to the existing bounds file. The application logger also owns
an ordered queue, rotates main.log and reports overflow without blocking the
main thread on disk writes. After stopping the core, shutdown gives both queues
up to three seconds to flush before resuming the native quit.

Use `main/core/native/quit-cleanup.js` for synchronous, one-time cleanup
registered during startup. `groupQuitCleanups` keeps adjacent callbacks
together only while a synchronous installation is in progress. Keep
handlers that veto shutdown or return a promise directly on the native
event. A callback registered during shutdown belongs to the next event.

## Settings, files and background jobs

The renderer queues GUI preference edits in
`renderer/features/application-state/settings-state-controller.js`. The host
writes through `shared/features/settings/settings-repository.js`. A normal
save publishes a confirmed snapshot. When a fixed-port save loses its reply,
verify the stored preference before later edits can reinstate an old random
port policy. The recovery path preserves unrelated on-disk top-level fields
without applying them to the current session. An explicit reload adopts
the disk snapshot. Ordinary whole-object writes do not merge arbitrary
concurrent changes.

The first edit can precede the creation of `cfw-settings.yaml`. A normal
first save checks the previously observed absence and directory before
renaming a complete temporary file. A new dashboard must make its own
observation. A protected retry after an interrupted creation requires a
strict read and current document and directory identity. It publishes by a
hard link without replacing a new arrival. On a volume without hard links,
a protected retry may fail. Reopen the application and verify the file
before retrying. If publication succeeds but cleanup cannot be confirmed,
the current dashboard warns that a temporary copy may remain. Check the
directory and permissions before sharing or backing it up. Never infer
ownership from a temporary filename alone. Ordinary rename cannot exclude
a concurrent change after the last check.

Core configuration initialization and port randomization use asynchronous IPC.
The PAC listener runs
in the main process and binds only to loopback. Profile reads, modification times,
and explicit deletion are restricted to the configured profile folder. Background
updates never sweep that directory. For an unsuccessful import, see the [cleanup checks and remaining
external-write race](invariants.md#dual-core-behavior).
Service Mode, system proxy, TAP, DHCP renewal, fixed terminal choices and current
core log reads are owned by the main process. Saved Profile and Proxy action
scripts execute in a separate Electron utility process, with notification, dialog
and DNS context operations mediated by the host. A script that does not finish
within 30 seconds terminates its worker and rejects pending script jobs. User scripts
retain their intentional Node capabilities; the utility process is not an OS sandbox
for those user-authored programs. Saved Mixin and tray scripts use the same worker;
Mixin validation compiles syntax without executing the submitted source. Profile
downloads and configured parsers use a separate worker with saved settings and
profile metadata, a two-minute default deadline, and cancellation by its requesting frame.
Saved per-URL download exceptions can raise finite size/time limits for trusted
subscriptions; the host and utility worker resolve the same shared policy.
## Network and operating-system access

The Router page also delegates DHCP startup, stop and live gateway/DNS policy to
the main process. The host validates the selected local interface and subnet,
owns the fixed UDP port 67 listener and its power-save blocker, and releases both
on dashboard navigation, destruction or application shutdown. Tests use fake
servers and never send DHCP packets to the developer's network.

The controller and PAC listener normally use loopback. The mixed-port
probe follows the proxy's actual bind scope over TCP and UDP. With LAN
access off it uses IPv4 loopback. With LAN access on, a wildcard can
require a dual-stack listener and a supported literal IP can select one
interface. The preflight has three outcomes. A clear port still needs
live confirmation, a conflict blocks the candidate, and an unresolved
hostname or possible service permission difference can leave availability
unknown. A probe error must not be reported as an occupied port.
Settings opens parser, script and GUI logs by fixed identity.

External editors receive only a private temporary document. The host loads the
editor command from saved settings and spawns it without a shell; shell pipelines
and redirection are not supported in custom editor commands. GeoIP downloads and
archive extraction for the CFW updater are hosted in the main process and
replace only the fixed `Country.mmdb` atomically, with bounded downloads and
expanded archives. The separate Mihomo Geo operation goes through the semantic
controller API. The core owns its sources, enabled databases and update logic.

User-defined executables come only from saved settings and their process handles
remain in the main process. Provider editing resolves names from the last
successfully applied configuration. Generated cache files stay under the fixed
provider cache directories; other File providers require a matching native file
selection before access is granted. Monaco cache links use validated hashes,
never renderer-supplied filesystem paths. Folder and current-log navigation also
use fixed host operations. HTTPS external links and loopback HTTP dashboard links
are validated by the host before opening.

An active MRS definition protects every provider resolving to its path, even
when the HTTP cache name ends in `.yaml`. The host rejects text reads, saves
and external editing for binary providers. The host also checks for Zstandard
frames on the bytes it decodes, before external open and at atomic publication.
Revealing a file uses the same path and consent checks. Inline providers have no
file operation and can run health checks when the core reports a test URL.
HTTP provider path rewrites respect platform path rules and keep proxy and
rule caches separate. File aliases sharing a cache reload after the download
completes. After rule-provider updates the renderer reads the collection once
per batch because Mihomo can reject a single-provider GET.
The built-in text editor sends the original provider content digest with
the save request. The host compares it against the file before publication.
An intervening download or edit invalidates the save. A failed save offers
a read-only draft, and switching cores retires pending provider operations.

The text and graphical profile editors submit the digest of the source they
read with `write-profile`. The host checks it again before publishing the
atomic replacement. The rule editor rereads the current document, merges
only the edited rule sections and sends the digest of that fresh read.
If the file changes during the save, the user can retain the draft and reload
the current version.

Windows TAP filters IPv4 multicast before lwIP/SOCKS in the pinned native helper
to prevent local discovery traffic from recursively re-entering the proxy. The
TAP management preference `tapAllowMulticast` defaults to false; explicit true
restores legacy forwarding and skips multicast route bypass. Preference changes
use the shared profile operation and restore the accepted TAP policy on failure.
`main/features/tun/multicast-routes.js` leases only the managed TAP's active multicast
route and restores its previous metric on cancellation, stop, or process exit,
without overwriting a subsequent route edit. Route bypass is best effort for
non-admin sessions; native packet filtering remains active independently of the
selected core and routing mode. Native source pins, builds, and portable packet
tests are documented in `scripts/native/tap-forwarder/README.md`.

## Primary owners

- `shared/core/clash-core/` owns core selection and routing-mode policy; `shared/core/network/clash-api.js` owns semantic controller operations.
- `main/features/clash-core/`, `service-mode/`, `network/` and `tun/` own native lifecycle, service management, firewall and TAP operations. Their renderer views never import these host modules.
- `main/entry/register-application-capabilities.js` composes authorized IPC across capabilities; renderer clients under `renderer/core/native` expose narrow operations.
- `renderer/features/home/` owns the shell, operation locks and startup coordination. After the initial profile attempt, `startup-adapter.js` schedules an immediate subscription check and a one-minute interval. Both use the same `profile-update-controller.js` to check due times, retries and in-flight requests. Manual refresh starts in Profiles. Explicit startup preparations have a separate lifetime from ordinary downloads waiting for the startup result.
- `renderer/features/settings/` owns Settings controls, settings proxies and workflow; `shared/features/settings/` owns reusable defaults/repositories, with host-only file operations adapted by main.
- `renderer/features/profiles/` owns local profile preparation, application and editing. `workers/utility/features/profiles/` plans downloads and parses subscriptions. `main/features/profiles/` owns the jobs and file commits. `shared/features/profiles/` holds shared persistence policy.
- `renderer/features/{proxies,providers,connections,logs,router,feedback}/` own their routed capabilities. Shared connection indexing and core compatibility are under the matching `shared/features` capability.
- `renderer/entry/` composes pages, shared components, configuration, language, semantic APIs and Vuex; it owns cross-feature wiring.
- `shared/core/i18n/` owns translated catalogs and language policy. `renderer/core/i18n/moment.js` owns the browser locale adapter.
- `shared/core/release/` owns release identity and trusted update selection; explicit release synchronization is documented in `docs/development/releases.md`.

Home provides two frozen per-instance capability objects: reactive state getters
and named operations. Routed pages inject these contracts through
`shared/core/runtime/home-workflow-contract.js`; they do not traverse Vue ancestors
or receive the Home instance. The capability identity coordinates profile
reservations across retained/remounted routes. `home/operation-workflow.js` owns
busy state, tray feedback and rollback; `home/startup-coordinator.js` owns pending
preparations and final readiness independently for every Home.

`renderer/features/settings/section-catalog.js` defines category order and
platform visibility for the Settings page and its Navigator. The section
registry pairs these entries with their Vue templates. To change a label or
control, start in `sections/<name>-section.template.html`. The binding helpers
apply the network-operation guard by preference key, and actions opt in explicitly.
Connections supplies its disconnect rows through an injected switch renderer.
The guard checks current busy state when an event fires, including events a
child retained before the operation started.

## Shared renderer UI

Shared components live under `renderer/features/renderer-ui/components/`. Their
factories take explicit runtime dependencies.
`renderer/entry/create-shared-components.js` constructs the shared controls and
dialogs. `renderer/features/renderer-ui/component.js` preserves existing scope
IDs so the authored CSS continues to target the same DOM. The root manifest
pins Vue, Vue Router, Vuex and browser build tooling. The root install restores
host dependencies from the app lockfile into the ignored `app/main/node_modules`
directory. See [runtime dependency verification](../development/native-dependencies.md#javascript-runtime-dependencies)
for the integrity checks and [renderer styles](../development/styles.md) for CSS assembly order.

`renderer/entry/mount-application.js` creates the Vue application, installs its
store, router and capabilities, and mounts one `RouterView` alongside the dialog
host. The host keeps refs to its own dialog instances and teleports their DOM to
the document body. Routed pages and dialogs receive the same settings, theme,
and platform data from the application. The app-local actions `$alert`, `$code`,
`$diff`, `$dns`, `$input`, `$menu`, `$script`, `$select`, and `$toast` delegate to
the respective instance after mount. An independent Vue application owns
independent dialog instances. Monaco link detection stays disabled in embedded
editors so navigation follows the host's public-link policy.

`scripts/build/build-monaco.js` checks the pinned Monaco, DOMPurify and esbuild
versions. It builds the local editor, workers and styles, copies their license
notices, and records the output hashes in `manifest.json`.
`scripts/build/build-renderer.js` bundles the dashboard and records its inputs
and output checksum. The sandbox loader supplies both asset locations at runtime.

The root install and test commands can reuse previously verified browser assets.
A changed input, missing file or mismatched output hash triggers a rebuild.
Packaging forces fresh local builds. See [incremental browser assets](../development/quality-gates.md#incremental-browser-assets)
for the commands and cache checks.

Browser preferences keep their persisted string keys in
`renderer/features/settings/local-storage-keys.js`. SSID overrides do not
replace permanent TUN, Mixin or system-proxy preferences.

## How to trace runtime behavior

For startup, follow `app/main/src/main/index.js` or
`app/main/src/renderer/index.js` into the appropriate entry directory. For
a UI change, start with the visible action in a feature template. The
[feature guide](../development/extending-electron.md) explains how to
follow handlers, injected operations and their tests. Static import and
IPC checks protect the boundaries. Exercise both the allowed and refused
paths with the actual caller to verify runtime behavior.
