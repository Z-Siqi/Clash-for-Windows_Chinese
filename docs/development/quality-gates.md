# JavaScript quality gates

Run `npm ci` from the repository root. `npm test` runs these quality
commands before the test groups. CI exercises the test path on Node 18
and 22.12. Packaging requires Node 22.12 or newer.

```sh
npm run lint
npm run format:check
npm run typecheck
```

Biome checks authored application JavaScript, build/development scripts and
tests. Empty production blocks, mutable declarations that can be `const`,
duplicate keys/parameters/cases, invalid `typeof` comparisons and unreachable
statements fail the gate. Empty fake callbacks are allowed in test files.
An intentionally empty production callback or catch needs a short explanation
of its actual cancellation, fallback or ownership constraint. Do not include
request contents, controller credentials or profile data in diagnostics.

## Formatting a focused change

The format check compares whole `.js`, `.d.ts` and `.template.html` files
under `app/main/src`, `scripts`, `app/test` and `types`. The scanner excludes
`scripts/refactor`. It normalizes Windows line endings and needs no Git history.
Use the pinned Prettier on individual files you changed and review the diff.

```sh
node node_modules/prettier/bin/prettier.cjs --write app/main/src/renderer/entry/create-pages.js
```

Replace that example path with your own. Avoid rewriting unrelated files.

## Strict application types

The first half of `npm run typecheck` runs the application source policy and
compiles templates with the shared compiler. Then `tsc -p jsconfig.json`
checks the application, its declarations, the declarations under `types/`
and the fixtures in `app/test/types/`. The ordinary test implementations
and build scripts are linted separately.

Every JavaScript module under `app/main/src` is part of the strict TypeScript
project. Start modules with `// @ts-check` for readers and editors. The compiler
also enables `checkJs` globally. Removing a marker cannot opt a module out.
Third-party packages use their declarations. The compiler does not recursively
check dependency implementations.

Describe injected dependencies with JSDoc or a small declaration file beside
the implementation. Use `unknown` for untrusted values and narrow them before
use. Type suppression comments and JSDoc `any` are rejected. The negative
examples in `app/test/types/dependency-contracts.js` ensure invalid dependency
shapes still fail. Keep those fixtures outside executable application source.

## Incremental browser assets

Focused test commands validate previously built Monaco and renderer assets.
Reuse requires matching authored inputs, lockfile, selected dependency bytes,
dependency filename inventories/package metadata, and every emitted asset hash.
Missing, additional or modified outputs cause a rebuild. Unused vendor file
contents do not invalidate a bundle, but resolution changes do.

`npm run build:monaco -- --force` and `npm run build:renderer -- --force` force
fresh builds. Packaging always uses that path. Development roots supplied with
`CFW_BUILD_ROOT` maintain independent caches. No cache artifacts are committed.

CI runs `npm ci` and `npm test` on Windows, Linux and macOS with Node 18 and
22.12. Native checks retain their platform skips. This matrix does not replace
manual GUI, driver, elevated-service or signed-package checks on real hosts.
