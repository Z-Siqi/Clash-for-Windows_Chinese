# Developer documentation

This directory documents the architecture, product invariants, decisions, and development procedures. Keep implementation-specific explanations beside the relevant code.

## First change

Run `npm ci` at the repository root. A [focused test](development/testing.md)
checks one behavior. The [source runtime guide](development/local-runtime.md)
explains how to open Electron with temporary data for the fixed smoke check
and what a normal launch can change on the host. Follow the
[feature guide](development/extending-electron.md) to trace an action across
a process boundary. Use [the PR template](../.github/pull_request_template.md)
to describe the change, compatibility and evidence.

## Contents

- [Contributing](../CONTRIBUTING.md) explains how to reproduce a problem, split changes, test a fix and review a pull request.
- [Startup troubleshooting](development/startup-troubleshooting.md) explains how to protect local profiles and distinguish a running helper from a managed core.
- [JavaScript quality gates](development/quality-gates.md) covers linting, formatting and checked dependency contracts.
- [`architecture/electron.md`](architecture/electron.md): Electron process boundaries, module layers, and IPC relationships.
- [`architecture/invariants.md`](architecture/invariants.md): Dual-core behavior, data directories, Service Mode, ports, and security boundaries.
- [`decisions/dual-core-support.md`](decisions/dual-core-support.md): Rationale and compatibility trade-offs for shipping legacy Clash and Mihomo together.
- [`development/testing.md`](development/testing.md): Cross-platform test commands, test layers, and contribution rules.
- [`development/extending-electron.md`](development/extending-electron.md): Practical feature extension paths, source owners, and focused regression checks.
- [`development/ipc-contracts.md`](development/ipc-contracts.md): Named IPC, validation boundaries, semantic clients and the generated payload reference.
- [`development/styles.md`](development/styles.md): Owned renderer styles, ordered cascade, generated CSS, and font assets.
- [`development/releases.md`](development/releases.md): Release metadata, packaging, and update delivery.
- [Dependency preparation](development/native-dependencies.md) covers the JavaScript runtime, platform files, Mihomo downloads, caches, offline builds and deliberate upgrades.
- [`development/macos-packaging.md`](development/macos-packaging.md): macOS app, DMG, signing, notarization, and release verification workflow.
- [`security-checks.md`](security-checks.md): CI security gates, coverage, and platform verification limits.

Update the relevant document when a stable constraint changes. For changes limited to a function's implementation, prefer updating code comments and tests.

## Document scope

Architecture documents describe the current system and its contracts. Decision
documents explain the rationale and trade-offs behind the design in use.
Development guides provide repeatable build, test and release procedures.
Known limitations belong beside the behavior they constrain, with a clear
distinction between implemented capabilities and unsupported operations.

Proposed work, priorities and completion tracking belong in GitHub issues or
Projects. Keep task lists, audit diaries and implementation roadmaps out of
these documents. Numbered instructions for an established procedure remain
appropriate; they describe how to perform an operation rather than its
development status.
