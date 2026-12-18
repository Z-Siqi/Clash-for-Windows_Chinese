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

1. Start at `renderer/features/clash-core/general-page.js` and the adjacent
   `general-page-workflow.js`. Check the submitted value and any error shown
   after editing. A displayed draft alone cannot prove that the core accepted it.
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

Run `npm run test:unit` for parsing, availability and recovery cases. Look for
`manual-mixed-port.test.js`, `mixed-port-availability.test.js` and
`mixed-port-recovery.test.js`. Run `npm run test:integration` for the General
page and startup scenarios. Include an occupied port and a rejected change
when modifying this path. See the [runtime invariants](invariants.md) for the
rules shared by both cores.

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
only Electron and keeps IPC private to isolated world 999. The main process loads
fixed local Monaco and browser bundles into that world after DOM readiness,
checking renderer, worker, stylesheet and HTML hashes. The page main world has no generic Node/IPC
bridge; CSP disallows string evaluation. Native transports and operating-system
operations stay in the host; profile parsers and scripts run in utility workers.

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
The Home shell releases its IPC, keyboard and timer subscriptions on unmount.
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

When someone clicks profile A and then B, three operations can finish at
different times. The host saves the selection, the renderer prepares the
configuration, and the core accepts the configuration. A successful save
alone tells the UI nothing about which rules the core has accepted.

`ProfileSelectionController` records the new choice and invalidates the
previous preparation before awaiting the save. Each dashboard has a
`ProfileRefreshSession`. It cancels obsolete preparation and keeps controller
writes in order, including a write that was already submitted when the user
clicked B. When investigating a wrong selection after rapid clicks, follow
the saved index, the last accepted controller payload and the live TAP state
through [the asynchronous switching tests](../../app/test/integration/profile-switch-races.test.js).

Successful configuration application advances the profile refresh revision;
updating an active subscription also reapplies its downloaded file. Proxy-provider
updates advance a separate proxy revision so retained proxy pages refresh without
resetting concurrent provider operations. Reads wait for pending configuration
application, and an older fetch cannot replace a newer proxy snapshot.

## Core startup and ownership

Native network enumeration, local core lifecycle, controller REST operations and
WebSocket subscriptions are owned by the main process. Renderer clients use named
IPC operations; callers cannot supply controller endpoints, transport overrides,
core executable paths or process IDs. These handlers authorize the dashboard's
main frame. Core startup resolves the packaged binary locally and accepts only
the standard or portable application data directory.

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

The main process restores dashboard bounds asynchronously before showing the
window. Only rectangles with a reachable title bar are reused. Window changes
are serialized to the existing bounds file. The application logger also owns
an ordered queue, rotates main.log and reports overflow without blocking the
main thread on disk writes. After stopping the core, shutdown gives both queues
up to three seconds to flush before resuming the native quit.

## Settings, files and background jobs

Settings and profile-list repositories also run in the main process. Profile
actions wait for the host to save the updated index before changing the visible
selection. This ordering lets a failed write leave the previous selection intact.
Core configuration initialization and port randomization use asynchronous IPC.
The PAC listener runs
in the main process and binds only to loopback. Profile reads, modification times,
and explicit deletion are restricted to the configured profile folder. Background
updates never sweep that directory. A failed import can discard only its own
unpublished download using a short-lived grant and matching file identity.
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

Port availability checks and random candidate selection use a named main-process
interface bound to loopback. Mixed-port changes still require confirmation from
the core that it activated the requested port. Settings opens parser, script and
GUI logs by fixed identity rather than supplying a filesystem target.

External editors receive only a private temporary document. The host loads the
editor command from saved settings and spawns it without a shell; shell pipelines
and redirection are not supported in custom editor commands. GeoIP downloads and
archive extraction are hosted in the main process and replace only the fixed
`Country.mmdb` atomically, with bounded downloads and expanded archives.

User-defined executables come only from saved settings and their process handles
remain in the main process. Provider editing resolves names from the last
successfully applied configuration. Generated cache files stay under the fixed
provider cache directories; other File providers require a matching native file
selection before access is granted. Monaco cache links use validated hashes,
never renderer-supplied filesystem paths. Folder and current-log navigation also
use fixed host operations. HTTPS external links and loopback HTTP dashboard links
are validated by the host before opening.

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
- `main/entry/register-core-ipc.js` composes authorized IPC across capabilities; renderer clients under `renderer/core/native` expose narrow operations.
- `renderer/features/home/` owns the application shell and startup/profile orchestration; renderer composition injects its dependencies.
- `renderer/features/settings/` owns Settings controls, settings proxies and workflow; `shared/features/settings/` owns reusable defaults/repositories, with host-only file operations adapted by main.
- `renderer/features/profiles/` owns profile application and editing; `workers/utility/features/profiles/` owns parsing and worker lifecycle. `shared/features/profiles/` owns shared persistence policy.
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

Settings and profile-list writes use same-directory atomic replacement. Queued store actions publish the new state only after the asynchronous write succeeds. Local-storage preferences keep their existing keys, and SSID overrides do not replace permanent TUN, mixin, or system-proxy preferences. Renderer refreshes are serialized per component instance to prevent asynchronous mixins from applying configurations out of order.

## How to trace runtime behavior

Start from `src/main/index.js` or `src/renderer/index.js`, follow the named composition, and then open the owning feature. Architecture tests enforce dependency direction and named delegation, reject numeric webpack loaders and regenerator state machines, and require descriptive production bindings.
