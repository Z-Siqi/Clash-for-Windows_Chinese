# Running authored sources locally

The ordinary application starts from `app/main/package.json`, whose `main` is
`src/main/index.js`. It uses the authored process modules and built browser
assets directly; a packaging step is not required.

## Prepare the runtime

Use Node 18 or newer for the repository tests. Use Node 22.12 or newer when
working with the pinned Electron package or packaging tools. Run `npm ci`
from the repository root. It verifies the app dependencies and builds Monaco
and the renderer. See [dependency preparation](native-dependencies.md) for
cache locations and offline inputs.

The GUI needs a desktop session and an unpacked, unmodified Electron runtime.
The root npm package provides checksums. Its presence alone does not establish
that a runnable distribution is available. Check the version and the ZIP name
for the host OS and CPU from the repository root.

```sh
node -p "require('./app/main/src/shared/core/release/release-config.json').electronVersion"
node -p "Object.keys(require('./node_modules/electron/checksums.json')).filter(k => k.endsWith('-' + process.platform + '-' + process.arch + '.zip') && k.startsWith('electron-v'))"
```

Use the matching [Electron release](https://github.com/electron/electron/releases)
archive. Compare its ZIP hash to the entry in `node_modules/electron/checksums.json`
before extracting to a separate directory. For example, on Windows x64 with
the current pin, run the following from the repository root and stop if
the hashes differ.

```powershell
$archive = "C:\path\to\electron-v44.13.2-win32-x64.zip"
$expected = node -p "require('./node_modules/electron/checksums.json')['electron-v44.13.2-win32-x64.zip']"
if ((Get-FileHash -Algorithm SHA256 -LiteralPath $archive).Hash -ne $expected) { throw "Electron checksum mismatch" }
```

Keep the distribution intact, including `resources/default_app.asar`
(`Contents/Resources/default_app.asar` on macOS). For an automated check
with temporary data, start with the [controlled source smoke](#controlled-source-smoke).

## Ordinary maintainer launch

**This uses the normal CFW profile and native capabilities.** Use a disposable
VM for work that could change the proxy, firewall, service, adapters,
autostart or protocol registrations. Never test with production credentials.

Run `npm run mihomo:prepare` at the repository root after `npm ci`. It assembles
the host native resources. Choose the directory matching the same host and CPU.

| Host | x64 directory | arm64 directory |
| --- | --- | --- |
| Windows | `app/build/native/win-x64` | `app/build/native/win-arm64` |
| Linux | `app/build/native/linux-x64` | `app/build/native/linux-arm64` |
| macOS | `app/build/native/darwin-x64` | `app/build/native/darwin-arm64` |

Change the working directory to the chosen directory, then launch stock Electron
with `../../../main` as its application argument. For example, on Windows PowerShell:

```powershell
Push-Location app/build/native/win-x64
try { & "C:\path\to\stock\electron.exe" ../../../main } finally { Pop-Location }
```

On Linux, use `"/path/to/stock/electron" ../../../main`; on macOS use
`"/path/to/Electron.app/Contents/MacOS/Electron" ../../../main`. The working directory
supplies normal platform `static/files`; the manifest supplies the authored entry,
and runtime path resolution finds the built HTML, styles, fonts and workers.
Run `npm run build:renderer` and restart Electron after changing a Vue component or
its CSS. Source launches load their assets from the generated renderer directory.

## Controlled source smoke

For fixed application scenes with temporary data and simulated native effects,
run from the repository root:

```sh
npm run dev:smoke -- "/path/to/stock/electron"
```

The wrapper checks the pinned runtime version, prepares the host dependency,
invokes the existing browser builders in a temporary output directory, and uses
the stock-runtime fixture to load the ordinary source manifest entry. It runs the
fixed page/Settings/Mixin/worker/isolation checks, exits and removes its profile,
logs and generated assets. It is an automated check, not an interactive product
or a sandbox for arbitrary user scripts.

The smoke checks isolation on the first dashboard document and again after
reload. A failed check on either document stops the run. In ordinary use,
if the app cannot confirm isolation, a native dialog offers **Retry** or
**Exit**. Retry loads the fixed local dashboard and repeats all checks.
If the security check keeps failing, verify the pinned Electron build and
the dashboard preload before trying again. Keep sandboxing and CSP enabled.

Exit retires the dashboard before waiting for native writes. The main
process can turn off its matching Windows proxy or restore a confirmed
macOS DNS change using this session's settings. If a native warning asks
you to check your proxy or DNS, inspect the corresponding system settings
before using the network again. A failed page cannot run normal quit actions.

The fixture fakes native command execution, proxy/DNS/firewall/service changes,
autostart, protocol registration, global shortcuts, notifications, power-save
blockers, certificate trust dialogs, clipboard, file dialogs and external shell
navigation. DHCP and native downloads are refused. Public update/ads/snippet
responses are simulated. Profile downloads are restricted to its loopback
subscription; executable parser sources are refused. Only the fixture's fixed,
checked utility-code probe may execute. Repository destinations and worker paths
must remain in its temporary data root, while packaged assets remain read-only
inputs. Windows launchers silently compare both current-user protocol default
values before and after a run, fail if either changes, and never restore them.

For Chinese screenshot checks on Linux, run `fc-list :lang=zh family` in the
same environment as Electron. With no matching font, the DOM can contain the
correct translation while the screenshot shows boxes. A CJK font in the test
image or a temporary Fontconfig directory supplies the glyphs. Open a captured
Chinese dialog and read its message and buttons before accepting the result.

## Packaged runtime

Packaging requires Node 22.12 or newer. macOS targets require a macOS host;
Windows installer production also needs Inno Setup. See the
[release guide](releases.md) and its platform prerequisites. Build with the
appropriate `npm run package:<target>` command. The ignored package directory is
recorded in `app/build/packages/<target>/latest.json` (or under `CFW_BUILD_ROOT`).
The normal package contains `resources/app.asar` next to `resources/static`.
Pass the ASAR to the [controlled stock-runtime smoke](testing.md) to inspect that
layout without launching the production executable against host state. Test
fixtures and development launchers are outside `app/main` and are not shipped.
