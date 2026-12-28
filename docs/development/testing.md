# Testing guide

## Standard entry point

Use a Git checkout with a resolvable `HEAD`. The acceptance evidence tests
call `scripts/run-electron-acceptance.js`, which records the result of
`git rev-parse HEAD`. Extracting a source archive alone cannot supply that
revision for the full suite. Install and run from the repository root.

```sh
npm ci
npm test
```

Tests use Node's built-in runner and support Windows, Linux and macOS. Tests
require Node 18 or newer. Packaging requires Node 22.12 or newer. The Windows,
Linux and macOS CI matrix covers Node 18 and 22.12.

The [JavaScript quality gates](quality-gates.md) check whole source files,
templates and the strict application type project. The files checked by each
tool differ. The npm test groups run the browser builders, prepare dependencies
for all supported targets, and run test files serially. The first run can need
network access to obtain pinned artifacts. For an offline host, prepare the
[verified inputs](native-dependencies.md) first.

For a quick iteration after installation, run a file directly. The first
command checks the Profiles page behavior and the second exercises the page
with its Vue bindings.

```sh
node --test app/test/unit/profiles-page-options.test.js
node --test app/test/integration/profiles-page.test.js
```

Direct invocation skips npm preparation. Regenerate changed renderer assets
with `npm run build:renderer` before checking built outputs. For a native test
use the npm group that prepares its resources. Start with the
[controlled source smoke](local-runtime.md#controlled-source-smoke) for
Electron itself.

The standard npm test groups first build Monaco and the browser renderer/styles from `app/main/src`. These builds do not synchronize tracked release metadata. The ignored `app/build/generated/monaco/` directory uses the exact `monaco-editor` and `esbuild` versions in the root lockfile; its manifest records dependency identity, license files and SHA-256 hashes. The ignored `app/build/generated/renderer/` directory records the browser bundle's source inputs and SHA-256 checksum. Architecture tests verify these assets and reject native renderer dependencies. Packaging scripts run both builds before creating the application ASAR. Browser HTML, fonts and relative UI images are assembled beside the renderer; main/preload/utility sources use explicit runtime paths in both development and packages.

For an actual Electron isolation smoke test, use `node scripts/run-electron-security-smoke.js <stock-electron-binary> [application-directory-or-ASAR]`. The runner refuses packaged application executables, creates temporary application paths and reports renderer sandbox status, unavailable Node modules, private bridge isolation, page rendering and script-worker isolation. Native proxy, firewall, service and process side effects are faked; native core compatibility has separate integration tests. When given a packaged ASAR, the fixture loads its normal manifest entry with packaged identity and its real adjacent resources directory, verifies HTML/CSS/font/worker paths, and seeds fake-process inputs from that package. It pins the controller port through explicit temporary saved settings so the loopback fake remains reachable. The stock launcher installs all native-effect fakes before loading production; it never launches the packaged executable against host state.

For repeatable visual and performance evidence, use
`node scripts/run-electron-acceptance.js <stock-electron-binary> <new-evidence-directory> [application-directory-or-ASAR|source] [trials=3]`.
Choose a new ignored directory under `app/build` for each revision and package.
The runner uses the same guarded fixture, compares the Windows protocol defaults
after each child exits, and preserves fixed-scene PNGs and a numeric `report.json`.
Run before and after with the same pinned Electron, machine, display scaling,
window dimensions, trial count, and quiet background workload. Inspect the PNGs;
DOM assertions alone do not establish visual equivalence.

Cold start means launcher spawn to a production-visible window with a populated
application view and a captured frame containing at least 16 sampled colors
below the title bar, using a fresh process and empty temporary profile.
Filesystem caches are not flushed; call it a fresh-process start, not a measured
physical disk cold boot. First-paint, seven-route, and 100k-connection memory
samples report Electron process working sets in KiB and renderer JS heap in bytes.
The summed working set can count shared pages more than once; compare like for
like rather than interpreting it as unique physical memory.

The load probe offers one 100,000-connection snapshot per second through the real
controller IPC/browser-worker path and times five completed snapshots, full-set
search and renderer timer delays while checking virtualization, sorting,
filtering, pause/resume, and retained navigation. Its completion rate measures
whether the renderer sustains that offered load, not maximum throughput or real
core/proxy bandwidth. Report min/median/max across trials, preserve individual
samples and host information, and report native platform skips explicitly.
For a sustained run set `CFW_ACCEPTANCE_SNAPSHOTS=120`. The runner accepts
5–3600 completed snapshots per trial and extends both watchdogs. It checks the
DOM row count at every completion and records skipped offers, peak row count
and checkpoints at the first, every fifteenth and last completion. Sequence
gaps count both offers skipped while a previous frame is still queued and
updates missed by the renderer between two observed completions. Renderer
heap samples are approximate and can be unavailable. Inspect the time series
alongside process memory and repeated trials before drawing conclusions about
long-term stability.

After a full source/package interaction run, repeated metric trials can set
`CFW_ACCEPTANCE_METRICS_ONLY=1` to stop after the same navigation, editor, profile
download/update, isolation and 100k-load checks, before the exhaustive control
walk. Record this mode and use it on both revisions. It does not replace the
full UI regression and interaction run.
`CFW_ACCEPTANCE_VISUAL_MATRIX=1` captures seven fixed surfaces for English and
Chinese in both light and dark mode, using the rendered language control and
temporary theme settings. This mode verifies the visible menu language and body
theme, records the matrix in the evidence report, and stops before the exhaustive
walk. Run a full interaction check separately; a matrix capture is not that gate.

## Choose a test group

| Command | Use it for |
| --- | --- |
| `npm run test:unit` | Policies, adapters and behavior in isolation |
| `npm run test:integration` | Files, Vue, IPC and real native-core compatibility on supported hosts |
| `npm run test:application` | Selected integration cases from the list in `scripts/run-test-group.js` |
| `npm run test:architecture` | Process boundaries, IPC contracts, syntax and generated assets |
| `npm test` | Quality gates plus architecture, integration and unit groups |

### Native checks that need a particular host

Ordinary runs verify the requested host and protocol with test doubles and
use real loopback listeners where supported. Wildcard TCP/UDP listeners
and the default mixed-port candidate search have separate native cases.
They report an explicit skip in ordinary runs. Prepare the dependencies
first. In a disposable guest with every external adapter disconnected for
the entire run, set `CFW_LOOPBACK_ONLY_GUEST=1` **only for** `npm run test:wildcard`.
The dedicated command checks both the opt-in and the live interface list.
It fails if the list is empty or any address is outside the loopback range.
An interface snapshot cannot enforce continued isolation.

Windows tests inspect the generated Linux desktop files without invoking WSL.
To exercise installation and removal against a temporary home, run
`npm run test:linux-desktop` on an isolated Linux host. The regular integration
group also runs the shell case on POSIX. Record platform skips separately
from failures and from native checks that actually ran.

## Test layers

- `app/test/unit/`: business behavior with injected fakes, serialization, compatibility layers, and composition assertions.
- `app/test/integration/`: packaged core hashes, native configuration checks, real core processes, and loopback APIs.
- `app/test/architecture/`: dependency direction, ownership boundaries, documentation policy, and JavaScript syntax.
- `app/test/fixtures/`: minimal configurations without user data or secrets.

The application gate is a subset of integration tests. It executes the named renderer factories and Vuex composition with the shipped Vue/Vuex runtime, temporary data directories, and injected operating-system boundaries. It also applies configurations to both packaged native cores over loopback and checks selected proxies and modes. These tests do not launch the Electron GUI or exercise real DNS, firewall, proxy, or service settings. Platform-specific core tests skip on unsupported targets; portable application tests still run. `npm test` discovers only `.test.js` files so fixture harnesses are not counted as test cases.

## Adding tests

Every bug fix needs at least one regression test that fails against the previous implementation. Prefer extracting platform policy into cross-platform unit tests. When a native binary is necessary, run the real integration test on supported platforms and skip it explicitly elsewhere.

Renderer application tests must use the production i18next translators and catalogs. Profile tests exercise the click/switch handlers, error dialogs, and the Proxies page data transformation, including malformed YAML, core validation rejection, and recovery with another valid profile. OS operations and dialog presentation are injected; application behavior is taken from the named production modules.

Shared renderer tests execute the production component factories with the shipped Vue/Vuex runtime. They check route matching and keep-alive metadata, theme updates, scroll restoration, dialog promises and keyboard events, editor validation and disposal, semantic API calls, Monaco provider registration, and disabled editor links. Use the helpers in `app/test/fixtures/vue-dom.js` or `mount-view.js` to mount Vue 3
components in jsdom and verify the actual DOM and emitted events. Use a
stock Electron fixture for browser layout and Electron GUI coverage. Component
tests inject Monaco and native operations where needed.

Window security tests require the production BrowserWindow options, HTML entry, preload loader, and auxiliary-window preload to agree: page worlds have no Node integration, the dashboard exposes no generic bridge, and Monaco loads before the renderer in the isolated preload world. When an Electron runtime is available, use `app/test/fixtures/electron-security-smoke` with temporary Electron `home`, `userData`, `sessionData`, `temp`, and `logs` paths. The fixture verifies that the real page world cannot observe `process`, `require`, runtime paths, or Monaco while the Vue root still mounts; it also drives Settings navigation, Script mode switching, initial Profile download, and an existing Profile update against a no-CORS loopback controller.

Profile parser and user-script tests inject network, filesystem, logging and
code-loading dependencies. They cover parser ordering, declarative YAML and
command mixins, subscription metadata, script selection and worker cleanup.
Profiles and General tests exercise the application classes with controlled
dialogs, stores, files and clocks. Scheduler tests check the first tick and
permanent shutdown.

Feedback tests render the page with the shipped Vue runtime and verify external
navigation and advertisement refresh with injected fakes. The update checks
exercise how General opens or copies a validated release link in both languages.
Installation and rollback are outside the [release check](releases.md#update-capability-boundaries).

Home, Settings, Proxies, Connections, and Logs tests execute their page owners with injected platform and transport boundaries. Composition assertions ensure the renderer entry remains small and delegates to those named factories.

Use temporary directories and loopback ports. The dedicated wildcard cases require the isolated guest described above. They must not change real profiles, system proxy settings, Service Mode, firewall rules, or the registry. CI runs the standard entry point on Windows, Linux and macOS.

The Electron security fixture also walks General, Proxies, Profiles, Logs, Connections and Settings controls, including conditional subforms and context menus. Its TAP installer completion, clipboard, file dialogs, autostart, native commands and external navigation are faked; it is not a driver-install test. On Windows, `tap-installer-launch.test.js` runs the production batch file through real `cmd.exe`, compiling the SetupAPI declarations and substituting inert registration and network operations to verify installer launch, waiting, repair selection and paths containing spaces, non-ASCII text and `&`. `tap-config-watchdog.test.js` runs the unchanged production supervisor with a fake OS state reader and worker body, testing completion despite a late or nonzero exit and rejecting incomplete configuration without touching adapters or the registry. `tap-profile-rollback.test.js` exercises real Vue watcher ordering and controller compensation, including rejected rollback and connection preferences. The native-core compatibility test also checks that both cores stop a loopback DNS listener and restore rules after a simulated TAP failure; it redirects `:53` to an allocated loopback port. Real driver installation still requires a disposable Windows environment.
