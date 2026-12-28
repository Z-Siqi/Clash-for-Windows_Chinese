# Application development and builds

`app/main` is the readable Electron application source. Generated files and packaged
applications are written below `app/build`; that directory is ignored by Git and must
not be committed.

Start with the [contribution guide](../CONTRIBUTING.md) and the
[source runtime guide](../docs/development/local-runtime.md). A packaged build
is optional for most code changes. For a quick check after installation, run
`node --test app/test/unit/profiles-page-options.test.js` from the repository root.

## Requirements

- Node.js 18 or newer for development and tests
- Node.js 22.12 or newer for packaging
- npm
- Windows PowerShell 3 or newer for the Windows wrapper scripts
- Bash for the native Linux/macOS default wrapper

Install the build tools and renderer dependencies from the repository root.

```powershell
npm ci
```

The install builds local Monaco and Vue renderer assets and restores the verified
host dependencies in `app/main/node_modules`. Native scripts, notices, images and
per-target allow-lists live in `app/main/resources`. Tests, packaging and
`npm run mihomo:prepare` assemble runtime files in `app/build/native`.

## Tests

All tests and fixtures live below `app/test`. The canonical gate remains:

```powershell
npm test
```

Focused gates are available while developing:

```powershell
npm run test:unit
npm run test:integration
npm run test:architecture
npm run test:application
```

The test commands rebuild Monaco and the Vue renderer in `app/build/generated`
and prepare and verify the locked Mihomo binaries for all six targets. A fresh checkout needs network
access on the first run; later runs reuse verified local files or the cache.

## Mihomo dependency

`app/main/resources/mihomo-core-manifest.json` locks the exact upstream version,
official release URLs and extracted binary SHA-256 hashes. The packaged application includes its core and needs no runtime download.

```powershell
# Optional: prefetch every platform, for example before going offline.
npm run mihomo:prepare -- --all
# Explicit offline verification/restoration (also available with --target win-x64).
npm run mihomo:prepare -- --all --offline
# Deliberate upgrade: resolve all platforms, then update the text lock and allow-lists.
npm run mihomo:update -- 1.19.33
```

The update command requires an exact version. Review and commit the manifest,
`MIHOMO_NOTICE.txt` and `service/core-hashes.json` changes, then run `npm test`.
Ordinary builds never discover a newer version or rewrite those tracked files.
The historical `update_mihomo_cores.ps1 -Version <version>` entry point delegates to
the same Node implementation. See [native dependency management](../docs/development/native-dependencies.md)
for cache, proxy and failure behavior.

## Packaging

Use one of the npm targets:

```powershell
npm run package:win-x64
npm run package:win-arm64
npm run package:linux-x64
npm run package:linux-arm64
npm run package:mac-x64
npm run package:mac-arm64
```

The native default wrappers detect the host architecture and select the matching
package target automatically:

```powershell
# Windows: detects AMD64 or ARM64. The window waits for a key before closing.
app\build_default.bat
```

```bash
# Linux/macOS: detects x86_64 or arm64. On Apple Silicon it also detects a shell
# running through Rosetta and selects the native arm64 package. It waits for a key
# before closing in a terminal.
bash app/build_default.sh
```

Unsupported operating systems and architectures stop with an explanatory error instead
of building a package for the wrong device. The explicit PowerShell wrappers in this
directory remain available when a particular target must be selected manually.

macOS packaging must run on a Mac. Its audited platform assets live under
`app/build/native/darwin-x64/static` or `app/build/native/darwin-arm64/static`.
Each target contains `Country.mmdb`, `clash-darwin`, `sysproxy`, and Service Mode
helper binaries; the locked Mihomo dependency is prepared automatically.
The packager validates those files and marks native executables as executable; an
incomplete target fails with an explicit list instead of producing a broken app.
Leave `CFW_CODESIGN_IDENTITY` unset for local unsigned packaging. Supplying
it on macOS requests signing by Electron Packager before the final native
files are copied. Follow the [macOS release steps](../docs/development/macos-packaging.md)
to verify the final app and helpers, disk image and notarization separately.

The packager reads the pinned Electron version and can require upstream
checksum retrieval even with a cached ZIP. See
[Electron package inputs](../docs/development/native-dependencies.md#electron-package-inputs).
Building for a different target cannot verify native startup, service behavior
or executable modes on that host.

Each invocation receives a unique output directory.

```text
app/build/packages/<target>/<UTC timestamp>-<process id>/
```

`app/build/packages/<target>/latest.json` points to the most recent successful output.
The build never deletes or overwrites an earlier package, so a previously built Windows
application may remain open while another build runs. Close running applications only
when you want to delete their old build directories manually.

The packager verifies the service allow-list and prepares the locked Mihomo for
the selected target. It builds Monaco and the renderer into `app/build/generated`,
stages the native app and its vendored dependencies, and adds the browser outputs
to the ASAR. It also copies the native UI assets and the selected platform's
Clash, Mihomo and service files into `resources/static`.

Build failures return a non-zero exit code and do not replace `latest.json`.
