// @ts-check
"use strict";

const { ClashCoreLifecycle } = require("../../main/src/main/features/clash-core/clash-core-lifecycle");
const { LocalCoreProcess } = require("../../main/src/main/features/clash-core/local-core-process");
const { resolveRuntimePaths } = require("../../main/src/main/entry/resolve-runtime-paths");
const { createOperationActivity } = require("../../main/src/shared/core/native/operation-activity");
const { NativeAdminClient } = require("../../main/src/renderer/core/native/native-admin-client");
const { RepositoryClients } = require("../../main/src/renderer/core/native/repository-client");
const { ClashApiClient } = require("../../main/src/renderer/core/native/clash-api-client");
const { CoreStreamClient } = require("../../main/src/renderer/core/native/core-stream-client");

const { MixedPortRecoveryController } = require("../../main/src/renderer/features/home/mixed-port-recovery-controller");
const { HomeEventSubscriptions } = require("../../main/src/renderer/features/home/event-subscriptions");

// TypeScript must report unused expectations if these public contracts become untyped.
/** @param {import("../../main/src/main/features/clash-core/clash-core-lifecycle").CoreLifecycleDependencies} dependencies */
function checkLifecycle(dependencies) {
    const lifecycle = new ClashCoreLifecycle(dependencies);
    lifecycle.start({ clashPath: "/temporary", coreType: "mihomo" });
    // @ts-expect-error A core cannot inherit an ambient user data directory.
    lifecycle.start({ coreType: "mihomo" });
    // @ts-expect-error Only the packaged core choices may cross the entry boundary.
    lifecycle.start({ clashPath: "/temporary", coreType: "external" });
    // @ts-expect-error The stop deadline is a duration, not unvalidated text.
    new ClashCoreLifecycle({ ...dependencies, stopTimeout: "2500" });
    // @ts-expect-error Core readiness is an optional text value, not an arbitrary object.
    lifecycle.start({ clashPath: "/temporary" }, (_type, value) => value?.missing());
}

/** @param {import("../../main/src/main/features/clash-core/local-core-process").LocalCoreDependencies} dependencies */
function checkLocalProcess(dependencies) {
    const core = new LocalCoreProcess(dependencies);
    // @ts-expect-error Native process stop accepts only a validated numeric deadline.
    core.stop("2500");
    // @ts-expect-error The injected ready callback has no required payload.
    new LocalCoreProcess({ ...dependencies, onReady: (value) => String(value) });
}

/** @param {import("../../main/src/main/entry/resolve-runtime-paths").RuntimePathDependencies} dependencies */
async function checkEntry(dependencies) {
    const result = await resolveRuntimePaths(dependencies);
    result.dashboardUrl.toUpperCase();
    // @ts-expect-error Entry composition supplies a filesystem path, not a URL object.
    resolveRuntimePaths({ ...dependencies, mainDirname: new URL("file:///temporary") });
    // @ts-expect-error Missing adapter methods must be detected before application startup.
    resolveRuntimePaths({ ...dependencies, path: {} });
}

async function checkActivity() {
    const value = await createOperationActivity().run(() => 1);
    value.toFixed();
    // @ts-expect-error Generic operation results must preserve their actual type.
    value.toUpperCase();
}

/** @param {import("../../main/src/renderer/core/native/native-admin-client").NativeAdminDependencies} dependencies */
function checkNativeCapabilities(dependencies) {
    const native = new NativeAdminClient(dependencies);
    native.tun.start(7890, null, "1700000000000-1", false);
    // @ts-expect-error Administrator operations accept a boolean setting, not text.
    native.systemProxy.set({ enabled: "yes", mixedPort: 7890 });
    // @ts-expect-error TAP cancellation identities are opaque strings.
    native.tun.cancel(1);
    // @ts-expect-error The service install method is the fixed 0/1 choice.
    native.service.install("winsw");
}

/** @param {import("../../main/src/renderer/core/native/repository-client").RepositoryDependencies} dependencies */
function checkRepositoryClients(dependencies) {
    const repositories = new RepositoryClients(dependencies);
    repositories.settings.saveAsync("/temporary", { showNotifications: true });
    // @ts-expect-error Saved profile identities are filenames, not timestamps.
    repositories.profiles.saveAsync("/temporary", { index: 0, files: [{ time: 123 }] });
    // @ts-expect-error Settings are a named record, not a list.
    repositories.settings.saveAsync("/temporary", []);
}

/** @param {import("../../main/src/renderer/core/native/clash-api-client").ClashApiDependencies} dependencies */
function checkSemanticControllerClient(dependencies) {
    const api = new ClashApiClient(dependencies);
    api.getConfig({ timeout: 1000 });
    // @ts-expect-error Controller deadlines must be numeric.
    api.getConfig({ timeout: "1000" });
    // @ts-expect-error Proxy selection is semantic named data.
    api.selectProxy("group", 123);
    // @ts-expect-error Configuration application uses the controller request object.
    api.putConfig("mode: rule");
    // @ts-expect-error Provider kinds are fixed by the semantic API.
    api.getProvider("arbitrary", "provider");
}

/** @param {import("../../main/src/renderer/core/native/core-stream-client").CoreStreamDependencies} dependencies */
function checkStreamClient(dependencies) {
    const stream = new CoreStreamClient(dependencies).openStream("logs");
    stream.on("message", (value) => value.toUpperCase());
    // @ts-expect-error Only controller stream event names are accepted.
    stream.on("arbitrary", () => {});
    // @ts-expect-error Stream readiness remains numeric.
    stream.readyState = "open";
}

/** @param {import("../../main/src/renderer/features/home/mixed-port-recovery-controller").PortRecoveryDependencies} dependencies */
function checkPortRecovery(dependencies) {
    new MixedPortRecoveryController(dependencies);
    const textPort = { ...dependencies, core: { ...dependencies.core, random: async () => "24001" } };
    // @ts-expect-error Port discovery returns a validated number, never user text.
    new MixedPortRecoveryController(textPort);
    const arbitraryChoice = { ...dependencies, view: { ...dependencies.view, choose: async () => "execute" } };
    // @ts-expect-error Recovery dialogs have only the three declared choices.
    new MixedPortRecoveryController(arbitraryChoice);
}

/** @param {import("../../main/src/renderer/features/home/event-subscriptions").HomeEventSubscriptionDependencies} dependencies */
function checkHomeLifetime(dependencies) {
    const owner = new HomeEventSubscriptions(dependencies);
    // @ts-expect-error An event subscription cannot register arbitrary IPC channels.
    owner.on("generic-node-bridge", () => {});
}

module.exports = {
    checkLifecycle,
    checkLocalProcess,
    checkEntry,
    checkActivity,
    checkNativeCapabilities,
    checkRepositoryClients,
    checkSemanticControllerClient,
    checkStreamClient,
    checkPortRecovery,
    checkHomeLifetime
};
