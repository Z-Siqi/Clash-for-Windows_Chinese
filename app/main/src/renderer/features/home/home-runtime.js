// @ts-check
"use strict";

const { createHomeCoreRun } = require("./core-run-adapter");
const { createHomePortRecovery } = require("./port-recovery-adapter");
const { createHomeEventSubscriptions } = require("./event-subscriptions");
const { createHomeProfileUpdater } = require("./profile-update-adapter");
const { createHomeStartupEnvironment } = require("./startup-environment-adapter");
const { createHomeDesktopSession } = require("./desktop-session-adapter");
const { createHomeProfileObservers } = require("./profile-observers-adapter");
const { createHomeShortcuts } = require("./shortcut-adapter");
const { createHomeStartup } = require("./startup-adapter");
const { createStartupCoordinator } = require("./startup-coordinator");
const { createHomeNetwork } = require("./network-adapter");
const { createHomeDesktopObservers } = require("./desktop-observers-adapter");
const { createHomePublicContent } = require("./public-content-controller");

/**
 * @typedef {import("./core-run-adapter").HomeCoreHost & import("./port-recovery-adapter").HomePortHost &
 * import("./profile-update-adapter").ProfileUpdateHome &
 * import("./startup-environment-adapter").StartupEnvironmentHome &
 * import("./desktop-session-adapter").DesktopHome &
 * import("./profile-observers-adapter").ProfileObservedHome & import("./shortcut-adapter").ShortcutHome &
 * import("./startup-adapter").HomeStartupHost & import("./network-adapter").NetworkHome &
 * import("./desktop-observers-adapter").DesktopObservedHome &
 * import("./public-content-controller").PublicContentHome} HomeRuntimeHost
 */
/**
 * @typedef {object} HomeRuntimeDependencies
 * @property {import("./core-run-adapter").HomeCoreDependencies} core
 * @property {import("./port-recovery-adapter").HomePortDependencies} ports
 * @property {import("./event-subscriptions").HomeEventSubscriptionDependencies} events
 * @property {import("./profile-update-adapter").ProfileUpdateAdapterDependencies} updates
 * @property {import("./startup-environment-adapter").EnvironmentAdapterDependencies} environment
 * @property {Omit<import("./desktop-session-adapter").DesktopAdapterDependencies, "events">} desktop
 * @property {import("./profile-observers-adapter").ProfileObserverAdapterDependencies} observers
 * @property {import("./shortcut-adapter").ShortcutAdapterDependencies} shortcuts
 * @property {Omit<import("./startup-adapter").HomeStartupAdapterDependencies, "events" | "environment" | "desktop" | "preloadAds" | "updateSubscriptions">} startup
 * @property {import("./network-adapter").NetworkAdapterDependencies} network
 * @property {import("./desktop-observers-adapter").DesktopObserverAdapterDependencies} desktopObservers
 * @property {import("./public-content-controller").ContentAdapterDependencies} content
 */

// One Home instance owns all of its asynchronous continuations and resources.
// Composition passes capability groups, rather than a generic renderer bridge.
class HomeRuntime {
    /** @type {(() => Promise<boolean | void>) | undefined} */
    #directoryRecoveryExit;
    /** @param {HomeRuntimeHost} home @param {HomeRuntimeDependencies} dependencies */
    constructor(home, dependencies) {
        this.home = home;
        this.closed = false;
        this.events = createHomeEventSubscriptions(dependencies.events);
        this.core = createHomeCoreRun(home, dependencies.core);
        this.ports = createHomePortRecovery(home, dependencies.ports);
        this.updates = createHomeProfileUpdater(home, dependencies.updates);
        this.environment = createHomeStartupEnvironment(home, dependencies.environment);
        this.observers = createHomeProfileObservers(
            home,
            dependencies.observers,
            (current) => this.core.ready(current),
            () => this.resumeStartup()
        );
        this.desktop = createHomeDesktopSession(home, { ...dependencies.desktop, events: this.events }, () =>
            this.observers.networkRefresh()
        );
        this.shortcuts = createHomeShortcuts(home, dependencies.shortcuts);
        this.network = createHomeNetwork(home, dependencies.network);
        this.desktopObservers = createHomeDesktopObservers(home, dependencies.desktopObservers);
        this.content = createHomePublicContent(home, dependencies.content);
        this.coordination = createStartupCoordinator();
        this.startup = createHomeStartup(home, {
            ...dependencies.startup,
            events: this.events,
            environment: this.environment,
            desktop: this.desktop,
            preloadAds: () => this.content.ads(),
            updateSubscriptions: () => this.updates.update()
        });
    }
    resumeStartup(afterUserAction = false) {
        if (!this.startup.awaitingConnection || this.closed || this.home.isInitializing) return;
        // The normal CONNECTED refresh must not race an explicit command.
        // runProxyOperation releases it once the user's selection is settled.
        if (this.home.proxyOperation && this.home.proxyOperation !== "core") return Promise.resolve();
        return this.startup.resumeAfterTimeout(() => this.beginLateStartup(), afterUserAction);
    }
    beginLateStartup() {
        const home = this.home;
        // The first waiters already received the timeout. Only new work can
        // share this connection's apply, including a replacement Core's.
        this.coordination.dispose(home);
        this.coordination = createStartupCoordinator();
        home.isInitializing = true;
        const active = home.profileActivation;
        if (home.profileApplyCount || home.serviceOperation) return false;
        if (!active || active.directory !== home.profilesPath || active.coreRevision !== home.coreRunRevision)
            return true;
        // An empty pre-load refresh never reached the Core. Preserve a real
        // running target and every uncertain result, including a lost reply.
        return active.phase === "failed" && !active.runningTime && !home.profiles?.files?.length;
    }
    /** @param {(() => Promise<boolean | void>) | undefined} handler */
    setDirectoryRecoveryExit(handler) {
        if (!this.closed) this.#directoryRecoveryExit = handler;
    }
    offerDirectoryRecoveryExit() {
        return this.closed ? Promise.resolve(false) : this.#directoryRecoveryExit?.() || Promise.resolve(false);
    }
    dispose() {
        if (this.closed) return;
        this.closed = true;
        this.#directoryRecoveryExit = undefined;
        this.home.stopping = true;
        this.events.close();
        this.startup.dispose();
        this.ports.dispose();
        this.core.dispose();
        this.updates.dispose();
        this.environment.dispose();
        this.desktop.dispose();
        this.observers.dispose();
        this.shortcuts.dispose();
        this.network.dispose();
        this.desktopObservers.dispose();
        this.content.dispose();
        this.coordination.dispose(this.home);
    }
}

module.exports = { HomeRuntime };
