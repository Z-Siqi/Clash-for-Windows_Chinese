// @ts-check
"use strict";

const { HomeRuntime } = require("../../main/src/renderer/features/home/home-runtime");
const { connectionStatus, proxyStatus } = require("../../main/src/renderer/features/application-state/status");

/** @param {import("../../main/src/renderer/features/home/home-runtime").HomeRuntimeHost} home @param {import("../../main/src/renderer/features/home/home-runtime").HomeRuntimeDependencies} dependencies */
function checkHomeRuntime(home, dependencies) {
    new HomeRuntime(home, dependencies);
    // Production uses opaque Symbol identities; fixtures may use text or numbers.
    new HomeRuntime(home, {
        ...dependencies,
        core: { ...dependencies.core, connectionStatus },
        ports: { ...dependencies.ports, connectedStatus: connectionStatus.CONNECTED },
        observers: { ...dependencies.observers, connectedStatus: connectionStatus.CONNECTED },
        desktopObservers: { ...dependencies.desktopObservers, systemProxyStatus: proxyStatus.SYSTEM_PROXY },
        startup: { ...dependencies.startup, connectionStatus }
    });
    // @ts-expect-error Core timing is a capability, not a duration value.
    new HomeRuntime(home, { ...dependencies, core: { ...dependencies.core, sleep: 100 } });
}

/**
 * @param {import("../../main/src/renderer/features/home/page-views").AppState} app
 * @param {import("../../main/src/renderer/features/home/page-views").HomePageView} home
 * @param {import("../../main/src/renderer/features/home/page-store-bindings").HomeStoreState} binding
 */
function checkHomeStore(app, home, binding) {
    /** @type {typeof app} */
    const sameStore = binding;
    /** @type {typeof app.settings} */
    const settings = home.settings;
    /** @type {typeof app.profiles} */
    const profiles = home.pfs;
    // @ts-expect-error Home settings retain the application settings contract.
    home.settings.tapAllowMulticast = "yes";
    // @ts-expect-error The profile index must be numeric.
    home.pfs = { files: [], index: "0" };
    // @ts-expect-error Proxy state must be a boolean.
    home.isSystemProxyOn = "true";
    return { sameStore, settings, profiles };
}

module.exports = { checkHomeRuntime, checkHomeStore };
