# Historical migrations

The former `apply-*.js` scripts and `extract-legacy-renderer-styles.js` performed
one-time migrations against the old `app/main/dist/electron` layout. They are
retired from the maintained tree. Do not restore or execute them against
`app/main/src`, or create forwarding files to make them run.

For historical review, the local `codex/archive-pre-src-migrations` branch is
pinned at `1db1cd4a04105bf2f7ee124c40c932ccc3b84edf`. The same 37 scripts are
available in public history at `c81e0c4f6d2ac2bf6c3dd9e1073f6942f1c44101`.
Use `git show <revision>:scripts/refactor/<filename>` to inspect a script without
restoring it. Source archives do not need those historical commands.

For current verification use `npm test` from the repository root. `check-baseline.ps1` remains an active Windows wrapper around that command.
