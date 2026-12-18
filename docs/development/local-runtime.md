# Running authored sources locally

The ordinary application starts from `app/main/package.json`, whose `main` is
`src/main/index.js`. It uses the authored process modules and built browser
assets directly; a packaging step is not required.

## Ordinary maintainer launch

Use Node 18 or newer. Install and build from the repository root.

```sh
npm ci
npm run mihomo:prepare
```

Wait for `npm ci` to finish before starting a test or build. It restores and
verifies the app dependencies and builds Monaco and the renderer. The following
Mihomo preparation command assembles the host native resources. The first install can take several minutes. For offline setup
and cache locations, see [dependency preparation](native-dependencies.md).

Use an unmodified stock Electron runtime matching `electronVersion` in
`app/main/src/shared/core/release/release-config.json` (currently 44.13.2), for the
host CPU architecture. Choose the native asset directory for that same host:

| Host | x64 directory | arm64 directory |
| --- | --- | --- |
| Windows | `app/build/native/win-x64` | `app/build/native/win-arm64` |
| Linux | `app/build/native/linux-x64` | `app/build/native/linux-arm64` |
| macOS | `app/build/native/darwin-x64` | `app/build/native/darwin-arm64` |

Change the working directory to the chosen directory, then launch stock Electron
with `../../../main` as its application argument. For example, on Windows PowerShell:

```powershell
cd app/build/native/win-x64
& "C:\path\to\stock\electron.exe" ../../../main
```

On Linux, use `"/path/to/stock/electron" ../../../main`; on macOS use
`"/path/to/Electron.app/Contents/MacOS/Electron" ../../../main`. The working directory
supplies normal platform `static/files`; the manifest supplies the authored entry,
and runtime path resolution finds the built HTML, styles, fonts and workers.
Run `npm run build:renderer` and restart Electron after changing a Vue component or
its CSS. Source launches load their assets from the generated renderer directory.

This ordinary source launch behaves as the actual application, including its
normal CFW profile and native capabilities. To exercise real proxy, firewall,
service, driver, autostart or protocol-registration changes without changing your
workstation, use a disposable VM. That recommendation applies to native-effect
testing, not to product installation requirements.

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
