# Repository instructions for coding agents

These rules apply to the whole repository. Preserve user work and keep changes scoped to the requested task.

## Repository shape

- Authored CommonJS source lives in `app/main/src/{main,preload,renderer,shared,workers}`. The renderer uses Vue 3, Vue Router 4 and Vuex 4. esbuild bundles Vue's runtime-only entry and the authored render functions.
- `src/main/index.js` starts the main composition under `src/main/entry`; `src/renderer/index.js` starts renderer composition. Keep executable adapters small.
- `app/main/static` owns UI/native images and tray assets. Builds assemble browser assets under ignored `app/build/generated`; packages contain generated assets and native host/worker sources, with no legacy `dist` forwarding aliases.
- `app/main/resources` owns native manifests, shared notices, Windows scripts in `common/win`, Windows images in `windows/imgs` and per-target signatures and service allow-lists in `targets`. Edit source inputs, never generated target copies. Windows target directories are `win-x64` and `win-arm64`.
- Native dependency bytes are pinned by `app/main/resources/native-assets-manifest.json`. Tests, packaging and `npm run mihomo:prepare` assemble `app/build/native/<target>/static/files` after root `npm ci`. Never replace unknown local bytes or change service allow-lists during routine restoration.
- `scripts/refactor/` retains archive instructions and the active test wrapper. Historical pre-src JavaScript migrations live only in the pinned archive history described there; never restore them as maintenance commands.

## Safe editing

- Inspect `git status --short` before editing. Never discard, relocate, stage, or overwrite unrelated user changes.
- Do not use destructive Git commands, mass formatting, or whole-bundle regeneration.
- Keep executable entries readable and free of numeric webpack module IDs or loaders.
- Put behavior in testable modules and keep executable entries limited to adaptation and composition. Each behavior must have one owner.
- Add short comments for non-obvious runtime constraints. Do not create session journals or temporary refactor narratives in `docs`.
- Run `npm ci` from the repository root for development and packaging. It restores ignored `app/main/node_modules` from the app lockfile and reviewed runtime tree/patch manifest before native or renderer builds. Never edit generated dependencies; deliberate upgrades update the lock, verified tree pins and reviewed patches together. Unknown local dependency edits are preserved by a failed preparation.
- After a deliberate app dependency lock change, root `npm run runtime:update` derives fresh review pins without changing the active runtime; review them before root `npm ci`. Keep exact prior-tree migration pins and the original legacy transition pin, and never add checkout-local dependency links.
- Never commit generated `app/output`, logs, user profiles, secrets, temporary data, or local settings.

## Architecture boundaries

- Process code imports only its own process and `shared/`. Browser workers cannot import utility workers; renderer code cannot import main, preload, or utility-process modules.
- `shared/` contains genuinely reused policy/infrastructure, with no Electron or Vue imports. Process-local `core/` owns infrastructure for that process; core modules must not import features or entry adapters.
- `features/<name>/` owns one capability. Imports may use its own capability (including shared files) and core infrastructure, never another feature.
- `main/entry` and `renderer/entry` compose features and adapt Electron IPC. Electron objects and system operations must be dependency-injected into behavior modules for tests.
- Renderer features use semantic Clash clients and the API contracts in `shared/core/network/clash-api.js`. Pass page dependencies through the composition entry. Use named component props, emits, slots or a scoped injection contract for communication.
- Sandboxed preloads are standalone adapters requiring only Electron. Keep the page main world free of a generic Node/IPC bridge. Follow [Extending the Electron application](docs/development/extending-electron.md) for route and component examples.
- Readable renderer markup may use sibling `*.template.html` imports exposing `{ render }`. The build compiler and test fixture loader share the same render body; packages retain runtime-only Vue. Keep behavior/DI in checked JavaScript, feature CSS and scope IDs intact, and test templates through the shared Vue fixtures before importing a page in direct Node tests.

## Product invariants

- Mihomo is the default for new settings; legacy Clash remains supported and explicit saved core choices must be preserved.
- Both cores use the same CFW data directory. Always pass that directory explicitly when starting a core, including Service Mode.
- Core selection, firewall rules, service allow-lists, and packaged filenames must agree for every supported platform and architecture.
- User-entered TCP ports are integers in `1..65535`. A manual mixed-port choice must not be silently replaced by random-port startup behavior.
- Keep the controller loopback-only by default. Do not weaken authentication, CORS, certificate, navigation, or firewall policy to make a UI test pass.
- Service helpers may start only hash-allow-listed packaged cores. Do not restore arbitrary command execution.
- Never print or persist controller secrets in logs, tests, screenshots, or documentation.

## Tests

- The canonical gate is `npm test` from the repository root. It must work on Windows and Linux with Node 18 or newer. Packaging requires Node 22.12 or newer for the pinned Electron tools.
- Builds/tests read release metadata; version changes are synchronized only by explicit `npm run release:sync`.
- Tests live under `app/test/architecture`, `app/test/unit`, and `app/test/integration`; fixtures live under `app/test/fixtures`.
- Use `npm run test:unit`, `npm run test:integration`, or `npm run test:architecture` for focused work.
- Add a regression test for every bug fix. Prefer a unit test for policy and an integration test when native-core compatibility is the claim.
- Tests must use temporary directories and loopback ports. They must not modify a developer's real CFW profile, proxy settings, firewall, service, or registry.
- Platform-specific tests must skip clearly on unsupported targets; portable logic must still run everywhere.
- `scripts/refactor/check-baseline.ps1` is only a Windows compatibility wrapper around `npm test`.

## Documentation and delivery

- `docs` is for stable, human-oriented project architecture, invariants, decisions, and development procedures.
- Explain implementation-local details beside the code. Update project documentation only when a durable contract changes.
- Before delivery, run the narrow tests while iterating, then `npm test` and inspect `git diff --check` plus `git status --short`.
- Stage and commit only task-owned paths. Report skipped platform checks and any remaining unverified runtime behavior.
