# Renderer styles

Edit `app/main/src/renderer/styles/`, then run `npm run build:renderer`.
The build writes `app/build/generated/renderer/styles.css`; setting
`CFW_BUILD_ROOT` relocates the entire generated asset tree. Generated CSS is
ignored by Git and is rebuilt before tests and packaging.

## Ownership and cascade

`manifest.js` records each stylesheet's owner, layer, description and Vue scope
IDs. `index.css` is its matching ordered import chain. The builder rejects
missing files, unregistered files, duplicate entries, mismatched import order,
undeclared scope IDs, nested imports and external network assets.

Use `theme/` for palette variables, `base/` for document primitives,
`components/` for reusable controls, and `features/<feature>/` for a page or
feature. `vendor/` preserves the recovered Tailwind reset, utilities and
variants; these are static inputs, not a new Tailwind compilation pipeline.
The layers describe ownership, not CSS `@layer` precedence.

Import order is part of behavior. Related owners can appear at several points
in the original cascade: for example, profile toolbar rules precede page rules,
and dialog surface overrides follow reusable dialog rules. Keep those fragments
separate and meaningfully named. Do not group all rules by owner if doing so
changes cascade order. When adding a file, register it in both the manifest and
the import chain at the intended cascade position.

The Vue 3 components retain `data-v-*` attributes. A scoped selector must
use the owning component's existing ID, and the manifest must declare that ID.
Parent and child root attributes can overlap, so moving scoped rules can affect
both components. Use the manifest descriptions to locate the corresponding
renderer feature or shared component under `app/main/src/renderer/`.

## Assets and build behavior

`scripts/build/build-styles.js` assembles the imports and serializes rules while
preserving selector order, declaration order, duplicate declarations, custom
property case and whitespace toggle values, keyframes and nested media rules.
It is a constrained assembler for the maintained CSS syntax, not a general CSS
optimizer or nesting compiler. Extend its parser and regression tests before
introducing syntax it does not support.

URLs are relative to the assembled `styles.css`, rather than each source file.
Keep fonts at `./fonts/<filename>`; the renderer build copies
`app/main/src/renderer/fonts/` beside the CSS. Packaging copies that generated
renderer directory, so source and packaged URL bases agree. New asset kinds
need an explicit renderer-build copy step and a package regression check.

## Validation

Run `npm run test:architecture` after a style change and `npm test` before
delivery. `app/test/architecture/styles.test.js` verifies source completeness,
ordered assembly, scope guards, source edit propagation, generated hashes,
HTML references, font bytes and serialization edge cases using temporary
directories. Packaging tests check the generated assets in the packaged tree.
These checks permit intentional style changes; they do not freeze a historical
stylesheet hash. Check the affected controls in the real Electron renderer for
layout, hover, focus, scrolling and each supported theme before claiming visual
equivalence.
