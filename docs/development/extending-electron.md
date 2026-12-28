# Extending the Electron application

Start in `app/main/src/`. The [architecture guide](../architecture/electron.md)
defines process ownership; the [testing guide](testing.md) explains the gates
and their runtime limits. Keep each behavior in one feature and compose its
dependencies at an entry point.

## Choose the owner

`main/` owns native capabilities and authorized IPC. `renderer/` owns Vue pages
and presentation. `preload/` contains standalone sandbox adapters, not a general
application API. `workers/browser/` owns connection processing;
`workers/utility/` owns profile parsing and explicitly enabled user scripts.
Put a policy in `shared/` only when multiple processes actually reuse it.

Process code can import its own process and shared modules. Within those trees,
core infrastructure cannot import features or entries, and features cannot import
other features. Composition belongs in `main/entry/` or `renderer/entry/`.
Pass runtime objects into constructors or page factories so tests can replace
operating system calls with fakes.
Home descendants receive `homeState` and `homeOperations` through the explicit
contract in `shared/core/runtime/home-workflow-contract.js`; extend that contract
and its owner rather than reaching through Vue parent instances.

Shared does not mean browser-safe: a shared repository may use injected host
storage, while a browser consumer must have an entirely browser-compatible
dependency graph. Browser builds reject Node built-ins transitively. Utility
workers intentionally retain Node capabilities for saved user scripts; this is
not an operating-system sandbox. Preload and native host exceptions must remain
explicit rather than being added to renderer code.

### Trace a page action

The router's child path can differ from the label. For example,
`/home/server` shows Profiles. Check `renderer/features/application-state/menu-items.js`
for the translation key and `renderer/entry/create-pages.js` for the
component factory. Existing paths and local-storage key strings are persisted.

For General, search for `handleHomeDirectoryOpen` in
`renderer/features/clash-core/general-page.template.html`. The implementation
in `general-navigation-actions.js` calls the injected `openHome` operation.
Only an empty string from `shell.openPath` means success. Other results and
rejections show one localized error if the view is still current. The error
view in `general-page.js` calls the same operation when it has a path but
does not use that feedback handler.

For the active data directory, follow `renderer/features/home/startup-environment.js`.
Home uses the host's portable-data probe to select `data` beside the executable
or `.config/clash` under the user's home and publishes `clashPath`. The renderer
entry binds the folder request. The main process checks allowed locations
and document ownership. Its list of allowed locations alone cannot tell a
tray action which one is active.

Page options compose Vue handlers within each feature. A short action can
live next to its method. A controller is useful when decisions span several
steps, as in `general-config-controller.js`. The General page session tracks
a particular view's lifetime and in-flight actions. Keep a second window or
a newly mounted view independent. Resist adding a registry entry, a second
forwarder or a new class for a single local event.

## Give each operation a lifetime

Before adding a class, decide who creates it and what ends its work. A user can
leave a route while the window stays open, or reload the window while a worker
is running. Storing all three lifetimes on one object makes it easy to apply a
valid reply to the wrong page.

| Lifetime | Example under `app/main/src` | Regression to check |
| --- | --- | --- |
| One route visit | `renderer/features/profiles/profile-file-monitor.js` | Leave the page or change directories while a read is pending. A late read must leave the new list alone. |
| One dashboard session | `renderer/features/home/desktop-session.js` | Reload the dashboard. A single native event must still reach exactly one listener. |
| One script request | `main/features/scripts/user-script-job.js` | Complete or cancel the job, then send a late reply. No effect may reach the previous caller. |

Keep the state, decisions and cleanup for an operation together. Give its
constructor only the dependencies it uses. Let the Vue component display the
result and forward user actions. Keep plain configuration as data. Put the
wiring in the entry or a small adapter so a test can construct the same class
with a controlled clock, storage failure or delayed reply.

When passing a method as a callback, check which object it expects as `this`.
A browser timer stored on a class instance can receive that instance as its
receiver and throw before the first tick. Use a callback that preserves the
original receiver. Test both the first tick and shutdown in the target runtime.
See `app/test/unit/interval-scheduler.test.js` and
`app/test/unit/profile-file-monitor.test.js` for focused examples.

## Add a page and component

### Compile readable templates

Put view markup in a sibling `*.template.html` file and import its `render`
function from the component's checked JavaScript adapter:

```js
// @ts-check
"use strict";

const { defineComponent } = require("vue");
const { render } = require("./status.template.html");

/** @param {{getLanguage: () => {status: () => string}}} dependencies */
function createStatusPage({ getLanguage }) {
    return defineComponent({
        name: "StatusPage",
        props: { label: { type: String, required: true } },
        computed: { labels: () => getLanguage() },
        render
    });
}

module.exports = { createStatusPage };
```

```html
<section class="status-page">
    <h1>{{ labels.status() }}</h1>
    <p>{{ label }}</p>
</section>
```

`renderer/features/feedback/lazy-image.template.html` is a production example.

The compiler records static context accesses, including conditional branches.
`integration/template-context.test.js` assembles the real page options and
checks these names against data, props, computed properties, methods, injections
and the global mixin. It also captures the objects passed by the settings render
helpers. Register new pages and their templates in the normal composition so
the test can find their owner. Dynamic keys, value types, emitted payloads and
nested objects still need focused type or mounted component tests.
Keep state, lifetime decisions and dependency contracts in JavaScript. Templates
use local props, computed values, methods, emits and slots. They cannot reach
through `$parent` or `$root`, cross process/feature ownership, contain script or
style blocks, or bypass the named IPC audit. Keep feature styles in their current
owned CSS files and preserve existing component scope IDs during conversion.

The pinned build compiler emits Vue runtime helpers; the application keeps the
runtime-only Vue entry. Templates and compiler inputs participate in validated
build caching, and packaging forces a complete build. No template compiler or
test loader enters the application resources.

Direct `node --test` remains supported. Import `app/test/fixtures/vue-dom.js`
before a page for DOM tests, or `compiled-templates.js` for a factory-only test.
The test loader compiles the identical render body through Node's CommonJS
loader without esbuild. Keep component bindings typed in JavaScript and
mount representative props, events, slot content and localized labels in tests.
`unit/vue-templates.test.js` and `integration/asset-build-cache.test.js` cover the
compiler, boundaries, scoped markup, Node imports and cache invalidation.

This example adds a read-only `/home/status` route using the same store and
translator as the dashboard. Create `renderer/features/status/page.js` with a
named page factory and a local component.

```js
"use strict";

const { defineComponent, h } = require("vue");

const CoreStatus = defineComponent({
    name: "CoreStatus",
    props: { label: { type: String, required: true } },
    render() {
        return h("p", { class: "core-status" }, this.label);
    }
});

function createStatusPage({ getLanguage, isConnected }) {
    return defineComponent({
        name: "StatusPage",
        render() {
            const labels = getLanguage();
            return h("section", [
                h("h1", labels.status()),
                h(CoreStatus, { label: isConnected() ? labels.connected() : labels.disconnected() })
            ]);
        }
    });
}

module.exports = { createStatusPage };
```

In `renderer/entry/create-pages.js`, import the factory, construct the page
and include `status` in the returned pages object.

```js
const { createStatusPage } = require("../features/status/page");

// Inside createRendererPages
const status = createStatusPage({
    getLanguage: language,
    isConnected: () => store.state.app.clashStatus === connectionStatus.CONNECTED
});
```

Add `"status"` to the child path list in
`renderer/features/renderer-ui/router.js`. The existing list gives new child
routes the retained-page policy. The existing Logs route is an exception. Mount the page in jsdom with a reactive fake
status and translator. Extend `app/test/integration/renderer-foundation.test.js`
to verify that the production router resolves `/home/status`, including its
keep-alive metadata. A sidebar entry also needs `/home/status` in the menu state
and a `status` catalog key mapping in
`renderer/features/application-state/menu-items.js`.

```sh
npm run build:renderer
node --test app/test/integration/renderer-foundation.test.js
npm run test:architecture
npm test
git diff --check
```

Run the [controlled source smoke](local-runtime.md) for Electron layout and
isolation checks. Use platform-sensitive UI tests for platform-only controls.

## Feature and regression index

Source paths below are relative to `app/main/src/`; test paths are relative to
`app/test/`. These are entry points for focused regression coverage, not a
substitute for the final `npm test` gate.

| Change | Source owners and required checks | Useful regression files |
| --- | --- | --- |
| Route or page | Renderer feature factory, `renderer/entry/create-pages.js`, `renderer/features/renderer-ui/router.js`; verify fallback, keep-alive and cleanup. | `integration/renderer-foundation.test.js`, the owning page test |
| Saved setting and its control | Check `renderer/core/storage/application-settings.d.ts` for the preference type. Edit the default in `shared/features/settings/settings-defaults.js` and the control in `renderer/features/settings/sections/<name>-section.template.html`. A new category also needs a catalog entry and a renderer in `section-registry.js`. Preserve saved values and publish the result after the write succeeds. | `unit/settings-defaults.test.js`, `unit/settings-persistence.test.js`, `unit/settings-page-render.test.js` |
| Controller or native IPC capability | For controller operations, extend `shared/core/network/clash-api.js` and `clash-api-contract.js`, `main/entry/register-clash-api-ipc.js`, and `renderer/core/native/clash-api-client.js` as needed. Native operations get a fixed host-owned handler/client. Test frame authorization, cancellation and bounded public errors. | `unit/clash-api-ipc.test.js`, `unit/native-admin-ipc.test.js` |
| Scheduled subscription updates | `renderer/features/home/startup-adapter.js` schedules both the first check and the one-minute interval. `profile-update-controller.js` decides which subscriptions are due. `event-subscriptions.js` binds events and owns timer cleanup. | `unit/home-startup-controller.test.js`, `unit/home-profile-update.test.js`, `unit/home-event-subscriptions.test.js` |
| Profiles and manual refresh | `renderer/features/profiles/profiles-page-options.js`, `profile-download-controller.js` and `profile-application-session.js`. Check an unsuccessful transfer, a changed target and a successful transfer followed by a rejected apply. | `integration/profiles-page.test.js`, `integration/subscription-feedback.test.js`, `integration/profile-switch-races.test.js` |
| Graphical YAML editor | In `renderer/features/profiles/`, follow `profile-editor-page.js` to `profile-document-session.js` for file reads and writes and `profile-config-reader.js` for validation. Check references after renaming or deleting a node. | `unit/profile-references.test.js` |
| Wake and reconnect | In `renderer/features/home/`, trace `isAppSuspend` in `profile-watch-options.js` to `resumed()` in `profile-observers.js` and the readiness probe in `core-run-controller.js`. For repeated file notifications, follow `captureFileReview` from `profile-file-monitor.js` to the [conditional profile read](ipc-contracts.md#conditional-writes-and-notifications). | `unit/home-profile-observers.test.js`, `wakeFixture` and the file burst tests in `integration/profile-switch-races.test.js` |
| Tray menus | `main/entry/start-application.js` supplies `trayActions` to both menus. In `main/features/tray/`, `build-context-menu.js` and `build-static-tray-menu.js` share `buildMoreItems` from `tray-menu-items.js`. Keep each menu's own state, order, labels and callbacks. | `unit/tray-menu.test.js`, `unit/tray-localization.test.js` |
| Local YAML and profile application | `renderer/features/profiles/prepare-profile.js` checks the mapping before submission. See [application outcomes](../architecture/electron.md#applying-a-profile-and-refreshing-pages). | `unit/profile-application.test.js`, `integration/profile-switch-races.test.js` |
| Download policy and errors | `workers/utility/features/profiles/profile-download-plan.js`, `shared/core/network/profile-download-failure.js` and `main/features/profiles/profile-download-commit.js`. Check parser order, rejected documents, size/time limits and atomic replacement. | `unit/profile-parser.test.js`, `unit/profile-download-policy.test.js`, `unit/profile-download-ipc.test.js`, `integration/profile-worker-commit.test.js` |
| Connections processing | `shared/features/connections/connection-model.js`, `workers/browser/connections-worker.js`, renderer connection client/page; preserve bounded visible results and pending updates. | `unit/connection-model.test.js`, `unit/connections-worker-boundary.test.js`, `integration/connections-worker.test.js` |
| Saved script execution | `workers/utility/features/scripts/`, `main/features/scripts/register-user-script-ipc.js`; keep saved-source ownership, fixed utility entry, deadlines and named context operations. | `unit/user-script-runner.test.js`, `unit/user-script-ipc.test.js` |
| Theme or component appearance | Edit owned files under `renderer/styles/theme`, `components` or `features`; preserve cascade position, scope attributes and relative URLs. | `architecture/styles.test.js`, affected component/page test, real renderer visual check |
| Localized label | Both catalogs under `shared/core/i18n/locales/`; read through the production translator during render or computation so language changes preserve drafts. Register intentional additions in the catalog preservation test instead of replacing baseline hashes. | `unit/i18n.test.js`, `integration/i18n-hotload.test.js` |
| Core selection or lifecycle | `shared/core/clash-core/` policies, host `main/features/clash-core/` and service composition; preserve Mihomo defaults, saved Clash choices, explicit shared data directory and packaged allow-lists. | `unit/core-capabilities.test.js`, `unit/service-mode.test.js`, `integration/core-api-compatibility.test.js` and [launch and helper checks](native-dependencies.md#service-helper-ownership) |
| Package assets or runtime paths | `main/entry/resolve-runtime-paths.js`, `scripts/build/build-renderer.js`, `scripts/build/package-application.js`; check both development and ASAR paths, generated assets and resource URL bases. | `unit/package-layout.test.js`, `unit/package-application.test.js`, `unit/sandboxed-renderer-loader.test.js` |

### Choosing where a preference belongs

Keep durable GUI defaults in `shared/features/settings/settings-defaults.js`.
For instance, a default-on boolean should preserve a saved `false`. Test
absent, enabled and disabled values, failed persistence and the control's
actual callback. Verify the saved value with a fresh store. A browser cache
key in `renderer/features/settings/local-storage-keys.js` has a separate
lifetime. Reuse the existing settings repository for ordinary UI settings.

For an ordinary template switch, `switchControl` in
`renderer/features/settings/render-helpers.js` binds a callback that assigns
`viewModel.settings[key]`. `renderer/entry/global-mixin.js` supplies the proxy
from `renderer/features/settings/settings-proxy.js`. Allowed edits go through
`PATCH_SETTINGS` in `renderer/entry/create-renderer-store.js`.
`renderer/features/application-state/settings-state-controller.js` queues writes
and commits `SET_SETTINGS_OBJECT` after a confirmed save in the current directory.
On rejection the proxy calls the mixin's `reportSettingsSaveFailure`.
See `integration/settings-page.test.js` for controls and
`integration/renderer-store.test.js` for queued edits and failed saves.

If a network setting can interfere with a pending operation, review
`renderer/features/settings/proxy-operation-guards.js` and test a control
opened before the busy period. The main process still owns authorization.
See [preference persistence](../architecture/electron.md#settings-files-and-background-jobs)
for the distinction between a failed write, an unknown result and a first edit.

### Subscription feedback

Selecting a local profile uses its saved file without starting a subscription
download. A successful download can trigger a separate application attempt.
`renderer/entry/create-pages.js` supplies `downloadProfile` to Profiles and Home.

- On a manual HTTP failure, `renderer/features/profiles/profile-download-controller.js`
  calls `$alert` for the active request. `profiles-page-options.js` supplies the
  sanitized message. `integration/security-settings.test.js` checks a loopback
  HTTPS 404 directly and through a CONNECT proxy.
- For scheduled checks, follow `renderer/features/home/profile-update-controller.js`
  through `profile-update-adapter.js` to `reportFailure` in `runtime-composition.js`.
  It logs a generic warning and calls `notify`. `renderer/features/renderer-ui/native-actions.js`
  checks `showNotifications` before creating a `Notification`.
  See `integration/subscription-feedback.test.js` for both preference values.

## Source, output and validation

The renderer uses Vue 3, Vue Router 4 and Vuex 4. The root manifest owns its
browser libraries. esbuild bundles the runtime-only Vue entry into the isolated
dashboard. The app installs its router, store and native capabilities once in
`entry/mount-application.js`. Dialogs render under the same app through
`Teleport` and share its injected services and settings.

A component factory can close over a semantic client or store selector. Use
direct component references in `h()`, bind listeners as `onEvent` properties
and pass slots as functions. Declare a component's events in `emits` and use
named item slots and stable keys for sortable lists. Read translated labels in
render or computed functions to preserve drafts when the language changes.

For example, the General section binds its notification switch with
`v-bind="switchControl('showNotifications')"`. The section helpers
`switchControl`, `selectControl` and `inputControl` use the saved preference
key to build the Vue props and event handlers. For an action that must pause
during proxy changes, pass `true` as the third argument to `actionControl`.
List its method in `proxy-operation-guards.js` so direct calls follow the same rule.

Home's `startTime` comes from `renderer/features/home/startup-environment-adapter.js`.
The traffic display measures elapsed time for this renderer session. Reloading
the dashboard resets it even if the main process is still running.

Each call to `startRenderer` owns its IPC subscriptions, scheduler and Monaco
registrations. The root releases these resources after its children unmount.
The host owns the native core across renderer remounts. Use the runtime's IPC
transport for feature subscriptions so a queued event cannot reach a retired app.

Start a page's stream, worker or timer when it becomes usable. A retained route
can resume in `activated` and pause in `deactivated`. Close resources in
`beforeUnmount`, including listeners and late work that would update a removed
view. Keep native and browser handles outside deep reactivity, as Connections
does with its worker client and the editors do with Monaco. Use a shallow ref or
`markRaw` when a handle must live on the component. A retained inner scroller
can install `setup: useRouteScroll` and use the `mixin-scroll-content` ref.
The [testing guide](testing.md) describes the Vue fixtures and Electron checks.

Edit per-feature CSS sources, not the single generated CSS asset.
`renderer/styles/index.css` and `manifest.js` define the ordered cascade;
`scripts/build/build-styles.js` emits
`app/build/generated/renderer/styles.css`. See [renderer styles](styles.md) for
scope ownership, source registration and URL rules. Packaging copies the
generated renderer assets, including CSS and fonts, into `app.asar/generated`.

`npm run test:unit`, `npm run test:integration` and
`npm run test:architecture` rebuild browser assets before their test groups.
For a direct `node --test <file>` invocation, first build the assets its fixture
uses. `CFW_BUILD_ROOT` relocates build outputs for isolated builds; tests that
inspect the default generated directory should run in their own checkout.
Use `CFW_MIHOMO_OFFLINE=1` with a prepared verified cache for offline native-core
tests; [native dependencies](native-dependencies.md) describes cache setup.

Before delivery, run `npm test`, `git diff --check` and `git status --short`.
Report platform skips and runtime checks that were not performed. VNode tests
do not prove layout, and fake native operations do not prove real firewall,
service or driver behavior. Test those capabilities in a disposable supported
environment before making a platform compatibility claim.
