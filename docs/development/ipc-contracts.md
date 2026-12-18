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

Main composition passes `createAuthorizedIpcMain` to registrations. It retains
the dashboard sender and main-frame checks. The isolated indicator retains only
its existing fixed Show action. Structural validation follows authorization;
it does not authorize a path, core, service, URL or operation. Invalid invoke
arguments reject and invalid one-way requests are ignored. Repository reads and
writes use asynchronous requests; the renderer exposes no synchronous IPC API. No diagnostic includes
request values or controller credentials.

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
