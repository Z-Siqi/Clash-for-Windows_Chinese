# Native build dependencies

## Retained platform assets

`app/main/resources/native-assets-manifest.json` pins the retained legacy cores,
native helpers, Wintun and the shared country database to the reviewed public commit
`c81e0c4f6d2ac2bf6c3dd9e1073f6942f1c44101`. Each retained entry records its original
source path, Git blob identity, byte length, SHA-256 and required POSIX mode.
The 26 canonical input paths contain 25 distinct byte sequences and assemble
33 native target paths. Service core allow-lists remain
independent and are not rewritten by restoration.

Windows x64 TAP uses the [OpenVPN 9.27.0 release](https://github.com/OpenVPN/tap-windows6/releases/tag/9.27.0). The resolver verifies the pinned Windows 10 ZIP and each AMD64 INF, catalog and driver before publication. It excludes DevCon, obsolete installers and prior driver trees. SetupAPI creates a missing adapter. Windows ranks driver updates through PnPUtil. Existing users can request an upgrade in General → TAP → Manage → Update. The app never installs a driver during startup.

The test runner, packaging and local Mihomo preparation restore and verify these inputs.
Installing JavaScript dependencies alone does not download platform executables.
`node scripts/build/native-assets.js` also prepares all targets explicitly.
Matching existing files seed a digest cache under
`app/build/dependencies/native-assets`. A missing file uses that cache, then an
available local Git blob as an optional offline seed, then its exact pinned
public HTTPS URL. A shallow checkout or source archive does not require Git
history: use a shared verified cache or allow the pinned download.

Set `CFW_NATIVE_ASSET_CACHE` to share verified bytes between checkouts and
`CFW_NATIVE_ASSET_OFFLINE=1` to refuse downloads. The native resolver also
inherits `CFW_MIHOMO_OFFLINE=1` when no native-specific setting is supplied.
Unknown existing destination/cache files and symlink paths fail without being
overwritten; hardlinked output files are refused before changing modes. Downloads have bounded size and timeout and are verified before
publication. Only missing files are restored; POSIX executable modes are applied
after verification on the same verified file descriptor. No downloaded native
file is executed during preparation.

The tracked inputs live in `app/main/resources`. Edit Windows scripts in
`common/win`, Windows images in `windows/imgs` and shared notices in `notices`.
Each `targets/<directory>` holds the platform signatures and reviewed service
allow-list. The manifest's historical `sourcePath` fields identify files in the
pinned upstream Git revision. They never refer to the current checkout.

Preparation assembles `app/build/native/<directory>/static`, including the database,
drivers and binaries. Windows targets are `win-x64` and `win-arm64`. Only the
selected platform's assembled tree is copied into packaged static assets. Do not
edit build outputs. A checkout-local digest receipt identifies previous generated outputs,
so later source edits can refresh them while unknown edits are preserved and
reported. Only receipt-identified stale outputs may be removed. Platform names,
CPUs and source directories are declared in the checked shared
`platform-assets.js` descriptor, reused by dependency resolution, packaging and
the guarded GUI fixture.

## JavaScript runtime dependencies

Root `npm ci` restores the ignored `app/main/node_modules` before native,
Monaco or renderer preparation. `npm run runtime:prepare` also restores it from
`app/main/package-lock.json` and the reviewed
`app/main/runtime-dependencies-manifest.json`. Installation takes place in an
ignored staging directory with lifecycle scripts and command shims disabled.
The resolver verifies the full upstream file tree, applies only declared patches,
verifies the complete patched tree, and publishes a separate runtime copy.
No Git objects or branch state are required.

Packaging also verifies the entire copied runtime against its separate package
tree pin after dependency pruning. The standard packager omits the dependency's
`combined-stream/yarn.lock`; every remaining file must match `packagedTree` in
the manifest. This metadata omission grants no exception for executable code.

The sole patch preserves the existing bilingual `sudo-prompt` permission-denial
and missing-polkit-agent messages. It records exact upstream and patched SHA-256
values and two literal replacements. It changes no command construction,
privilege checks, cancellation policy or native behavior. Other upstream package
metadata, documentation and type files are retained as installed from the lock.

`CFW_RUNTIME_CACHE` selects a shared verified runtime cache;
`CFW_RUNTIME_OFFLINE=1` also prevents npm from fetching missing registry artifacts.
The regular npm package cache can seed a first offline installation. Run through
`npm run runtime:prepare` so the current npm CLI is explicit, or supply
`CFW_NPM_CLI` when calling the Node script directly.

Warm preparation verifies the existing runtime tree and skips npm work. Unknown
files or edits, case collisions, symlinks and hardlinked dependency files fail
without replacing the tree. Exact prior locked trees have explicit transition
pins. The original legacy checkout alone has a separate transition digest with
CRLF normalization; it is not an allowance for future package edits.
A second check after moving that recognized tree protects intervening edits and
rolls them back intact. Cache content and publish staging are separate, so shared
caches may reside on another Windows drive or POSIX filesystem.

For a deliberate dependency change, update `app/main/package.json`, then run
`npm run runtime:update` from the root. The review command regenerates the lock
and installs a fresh staging tree without running npm inside the active runtime.
It verifies each existing patch's exact input/output,
derives source and package pins, and retains exact previous-tree transition pins.
It does not adopt or overwrite the active runtime. Local linked dependencies are
rejected so a source archive cannot depend on another checkout.

Review the dependency graph, unchanged retained package integrity values, tree
digests and patch hashes together. Then run root `npm ci`, `npm test`, packaging,
and the guarded source and ASAR checks. The architecture gate also requires every
declared runtime dependency to have an authored runtime consumer. Application
release version synchronization leaves the dependency identity unchanged.

## Mihomo as a build dependency

Mihomo remains an independent core process. The repository tracks its dependency
manifest, license/source notices and Service Mode hash allow-lists, while its six
executable files are ignored build inputs. Existing core selection, resource paths,
controller policy and shared CFW data-directory behavior are unchanged.

## Normal development and packaging

Run `npm ci` from the repository root. The host dependencies are restored under
`app/main/node_modules`. Then run `npm test` or `npm run package:<target>`. The test runner prepares all six
platforms because portable asset and service tests inspect foreign architectures;
packaging prepares only its explicit target. The existing Windows and POSIX build
wrappers and release runner use that same packaging entry point.

`npm run mihomo:prepare` prepares the host target. Use `-- --all` to prefetch every
target, or repeat `--target <name>` to select specific targets. Supported names are
`win-x64`, `win-arm64`, `linux-x64`, `linux-arm64`, `mac-x64`, and `mac-arm64`.
The Linux/macOS service-helper build commands also prepare their target cores.

The single lockfile is `app/main/resources/mihomo-core-manifest.json`. Its exact version,
official upstream URLs, platform filenames and SHA-256 hashes must agree. The
resolver verifies the existing service allow-list before fetching anything, then
accepts only a matching binary with the correct executable format and CPU type.
Ordinary preparation never changes the lockfile, notices or service allow-lists.
Missing or corrupt inputs stop packaging if they cannot be restored and verified.

Verified executables are cached by digest under `app/build/dependencies/mihomo`.
Existing matching platform files can seed the cache without network access. A
custom `CFW_MIHOMO_CACHE` directory can be shared between checkouts; each cached
file is checked again before use. Do not place that directory in tracked source.
CI caches these files using the host OS and lockfile identity.

Set `CFW_MIHOMO_OFFLINE=1` for all preparation invoked by tests or packaging, or
pass `--offline` to `mihomo:prepare`. Missing or invalid cache entries produce an
error; the resolver never falls back to a floating version. Online requests support
`HTTPS_PROXY`/`https_proxy` and `HTTP_PROXY`/`http_proxy`, HTTPS redirects, bounded
download sizes and timeouts. ZIP paths are never extracted to disk; only the single
Mihomo executable is streamed to an owned staging file. Downloaded cores are not
executed by the resolver.

Preparation and updates take a checkout-local exclusive lock at
`app/build/dependencies/mihomo.lock`. Retry if another preparation is running. If a
process was forcibly terminated, confirm that it has stopped before removing this
lockfile and retrying. Staging directories are uniquely allocated and cleaned up
after success or failure.

## Deliberate version upgrades

Run `npm run mihomo:update -- <exact-version>` (an optional leading `v` is accepted).
The compatibility PowerShell entry point `app/update_mihomo_cores.ps1` requires
`-Version` and delegates to the same cross-platform updater.

The updater downloads official release assets for every supported target, validates
their formats and CPUs, and records the extracted hashes. For a new version, this
explicit command establishes the hashes that must be reviewed; later builds verify
against them. Resolving an already locked version rejects changed upstream bytes.
All platforms and associated metadata are staged before replacement. A download or
extraction failure leaves the previous release intact; a replacement failure rolls
back earlier replacements. This is a file transaction, not a crash-proof database:
after power loss, inspect the lockfile and rerun preparation before building.

Review and commit the manifest, six `MIHOMO_NOTICE.txt` files and six
`service/core-hashes.json` files. The latter preserve legacy Clash and macOS system
proxy helper hashes and the Windows `wintun.dll` dependency hashes while pinning the new Mihomo digest. Run `npm test`, then the
appropriate platform packaging and runtime checks. Binaries and caches must stay
out of Git; an architecture test rejects indexed Mihomo executable paths.

This arrangement stops new binary revisions from accumulating. Existing binary
objects remain in Git history; no history rewriting or remote updates are part of
the dependency preparation or upgrade commands.
