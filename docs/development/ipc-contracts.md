# Application IPC contracts

The executable catalog is `app/main/src/shared/core/ipc/contracts.js`. It owns
wire names, request methods, operation argument schemas and main-to-renderer
event schemas. [The generated reference](ipc-reference.md) lists every direction
and argument contract. Names and payload shapes are shared infrastructure;
feature-specific authorization and filesystem policy remain in their owners.

Renderer composition wraps Electron once with `IpcTransport`. It validates
outgoing arguments, unwraps Vue proxies before structured cloning, rejects
malformed host events and releases subscriptions on disposal. Features receive
semantic clients or an explicitly scoped dependency contract. The classes under
`renderer/core/native` own cancellation IDs, subscriptions, activity and cleanup;
their factories preserve bound methods for existing composition callers.

## Sender and document lifetime

`main/entry/register-application-capabilities.js` wires the feature
registrations. `main/core/native/authorized-ipc.js` checks both the sending
WebContents and its current main frame. The dashboard is the normal requester.
The speed indicator has one exception. Its own current main frame can invoke
`WINDOW_CONTROL` with exactly one argument, `"show"`. It cannot hide or toggle
the dashboard. The same request name is available to the dashboard with its
own argument set. Check the caller as well as the channel name.

After authorization, invalid invoke arguments reject and invalid one-way
requests are ignored. No schema authorizes a path, core, service or URL.
Long-running operations also check whether their original caller still owns
the work. A frame replacement, a retired core or a new directory can invalidate
a pending result even if its shape is valid. Keep diagnostics free of request
values, comparison digests and credentials.

Main event producers call `sendToRenderer`, which validates the event schema
before sending. Renderer subscriptions validate again before calling feature
callbacks. Request and event schemas are distinct even for bidirectional names.
For example, tray operation events may include a main request ID while their
renderer acknowledgements use the declared request shape.

The speed-indicator sandbox preload is standalone because Electron sandboxed
preloads may load only Electron. Its two local constants must exactly match the
shared catalog. An execution test verifies the channel-specific listener, fixed
click message, argument guard and absence of a page-world bridge. The indicator
loads the packaged, script-free `static/indicator.html` with a restrictive CSP.
Frames travel through the dedicated preload without writing temporary files.

## Conditional writes and notifications

The [reference](ipc-reference.md) lists wire shapes. These fields narrow
existing operations. They do not grant extra file or network access.

| Request or event | Meaning at the receiver |
| --- | --- |
| `CFW_REPOSITORY` | A strict `settings-load` with `requireReadable` distinguishes a verified read from startup defaults. A `settings-save` with `createOnly` needs the host's interrupted first-creation evidence. See [preference recovery](../architecture/electron.md#settings-files-and-background-jobs). |
| `CORE_CONFIG` | `update-value` accepts `expectedMixedPort` only for a conditional mixed-port change. It checks the saved value, including legacy zero or a missing key. The comparison does not permit entering zero as a manual port. |
| `PROFILE_DOWNLOAD` | Current callers targeting a saved file pass its `time` and `headersDigest`. The host checks for a changed source before processing. A legacy request without the digest cannot detect a header-only change at that boundary. Keep the check in new code. The digest compares saved header text. It neither authenticates a request nor supplies the outgoing `headersString`. A pasted URL or protocol import does not automatically send saved account headers. |
| `PROFILES_REPOSITORY` | A conditional `save` includes a `previous` snapshot for the list operation. A source digest can bind it to the expected file contents. A list index alone cannot identify a downloaded file after reordering. |
| `PROFILE_FILES` and `PROFILE_FILES_CHANGED` | A structured `write-profile` may carry a positive safe-integer `editId`. A matching event identifies that edit, and `"download"` identifies a known download. A `"replaced-edit"` event carries the superseded ID while the replacement still needs a normal reload. A plain filename retains normal observation for older callers and external edits. Origin hints only avoid duplicate refreshes. |

`read-profile` normally returns text. For a failed startup or wake refresh,
`review: true` requests a stable read with two in-memory comparison values.
The host checks the frame, directory, saved entry and file on each request.
Passing the last `version` as `review` returns `null` if the file still matches,
avoiding a second body read. Otherwise the host verifies the open file and
its directory entry before returning `source`, `version` and `writeVersion`.
An access-time change alone does not count as a save. A change in metadata
alone can require a fresh body check even when `writeVersion` is unchanged.
If opening or checking the file fails after the initial identity check, the
host can return only `unavailable`. Pass this value back as `review` to avoid
reopening the same failed file on access notifications. A new write time,
size or file identity permits another body check. Keep the failure visible
until a verified change or an explicit retry. No comparison value grants
access. Never log or persist them.

Use `app/test/unit/repository-ipc.test.js`, `profile-download-ipc.test.js`
and `profile-file-watchers.test.js` for host checks. Pair these with
`app/test/unit/profile-file-monitor.test.js` and the real renderer callers.
Verify an accepted request and the same arguments from an obsolete or
unauthorized frame. A rejected case must leave the target and any worker
launch count unchanged.

## Adding or changing a contract

1. Add the constant and request/event schema to the shared manifest. Use explicit
   operations and structured DTOs; do not add a generic command channel. Keep
   optional production values such as absent TAP preferences compatible.
2. Use `IPC_CHANNELS` at every caller and registration. Keep the existing sender,
   frame, credential, path, core allow-list and activity checks. Return the
   feature's existing safe response envelope.
3. Inject the transport into a checked semantic client. Declare the smallest
   transport method set and explicit argument/result types. Add negative type
   fixtures when a meaningful misuse would otherwise compile.
4. Test representative production arguments and malformed arguments at both
   process boundaries, plus cancellation/disposal for long-lived operations.
5. Run `node scripts/generate-ipc-reference.js`, focused tests and `npm test`.

`app/test/architecture/ipc-contracts.test.js` parses all authored source. It
checks catalog names and direction/method, follows transport and method aliases,
destructuring, local wrappers, object-held transports, `bind`, `call` and `apply`,
and rejects computed transport method dispatch outside the validator. Ordinary
EventEmitter lifecycle events remain independent. Finite maps of catalog
constants are supported; mutable or dynamically supplied names require an
explicitly reviewed typed forwarding adapter. The exact approved receiver/method
sites are listed beside the audit, with no file-wide bypass.

The audit is a static architecture constraint, not a replacement for runtime
validation or a whole-program JavaScript proof. Runtime guards enforce dynamic
arguments at both IPC boundaries. Neither gate depends on Git history, branch
state, or a shallow checkout having baseline objects.
