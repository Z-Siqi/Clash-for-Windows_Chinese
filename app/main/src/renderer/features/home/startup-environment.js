// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");

/** @typedef {{proxyCore?: string, hideTrayIcon?: boolean, hideAfterStartup?: boolean, profilePath?: string}} StartupSettings */
/**
 * @typedef {object} StartupEnvironmentDependencies
 * @property {Pick<import("../../../shared/core/ipc/contracts").RendererIpc, "invoke" | "send">} ipc
 * @property {{read: () => {stopping: boolean, devMode: boolean, settings: StartupSettings, clashPath:
 * string}, visible: (value: boolean) => void, started: () => void, development: (value: boolean) => void,
 * executable: (path: string) => void, theme: (value: boolean) => void, paths: (home: string, clash:
 * string, portable: boolean) => void, profiles: (path: string) => void, local: (value: boolean) => void,
 * dns: (addresses: string[]) => void}} state
 * @property {{restoreRoute: () => Promise<unknown>, pac: (result: unknown, error?: unknown) => Promise<unknown>}} view
 * @property {{initialize: () => Promise<unknown>, loadConfiguration: () => Promise<unknown>, loadSettings: () => Promise<unknown>, randomizePorts: (lightweight: boolean) => Promise<unknown>}} configuration
 * @property {{dns: () => Promise<string[]>, pac: (folder: string) => Promise<unknown>, serviceStatus: () => Promise<unknown>, activeStatus: unknown}} services
 * @property {{join: (...parts: string[]) => string, isMac: () => boolean, isWindows: () => boolean, lightweight: () => boolean}} platform
 * @property {(event: "mode" | "dns-failed" | "pac-started" | "pac-failed") => void} report
 */

// This owner resolves the data directory and saved preferences before any core
// choice or port allocation. Each asynchronous boundary checks renderer lifetime.
class HomeStartupEnvironment {
    /** @param {StartupEnvironmentDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
        this.closed = false;
        this.executablePath = "";
    }
    alive() {
        return !this.closed && !this.dependencies.state.read().stopping;
    }
    async prepareDesktop() {
        const { ipc, state, view, report } = this.dependencies;
        await ipc.invoke(IPC_CHANNELS.GLOBAL_SHORTCUT, "capture", false);
        if (!this.alive()) return false;
        const visible = await ipc.invoke(IPC_CHANNELS.WINDOW, "isVisible");
        if (!this.alive()) return false;
        state.visible(!!visible);
        state.started();
        const packaged = await ipc.invoke(IPC_CHANNELS.APP, "isPackaged");
        if (!this.alive()) return false;
        state.development(!packaged);
        report("mode");
        view.restoreRoute().catch(() => {
            // Duplicate navigation does not own startup readiness.
        });
        const executable = state.read().devMode ? "" : await ipc.invoke(IPC_CHANNELS.APP, "getPath", "exe");
        if (!this.alive()) return false;
        if (typeof executable !== "string") throw new Error("Application executable path is unavailable");
        this.executablePath = executable;
        state.executable(executable);
        const dark = await ipc.invoke(IPC_CHANNELS.NATIVE_THEME, "shouldUseDarkColors");
        if (!this.alive()) return false;
        state.theme(!!dark);
        return true;
    }
    async prepareConfiguration() {
        const { ipc, state, configuration, services, platform, report, view } = this.dependencies;
        const home = await ipc.invoke(IPC_CHANNELS.APP, "getPath", "home");
        if (!this.alive()) return false;
        if (typeof home !== "string") throw new Error("Application home path is unavailable");
        const info = await ipc.invoke(IPC_CHANNELS.APP, "getRuntimeInfo");
        if (!this.alive()) return false;
        if (!info || typeof info !== "object") throw new Error("Application runtime information is unavailable");
        const portableDataExists = "portableDataExists" in info && info.portableDataExists === true;
        const folder = portableDataExists
            ? platform.join(this.executablePath, "../data")
            : platform.join(home, "/.config/clash");
        state.paths(home, folder, portableDataExists);
        await configuration.initialize();
        if (!this.alive()) return false;
        await configuration.loadConfiguration();
        if (!this.alive()) return false;
        if (platform.isMac()) {
            services
                .dns()
                .then((addresses) => {
                    if (this.alive()) state.dns(addresses);
                })
                .catch(() => {
                    if (this.alive()) report("dns-failed");
                });
        }
        await configuration.loadSettings();
        if (!this.alive()) return false;
        ipc.send(IPC_CHANNELS.CORE_TYPE_CHANGED, state.read().settings.proxyCore);
        if (platform.isWindows()) {
            try {
                const result = await services.pac(folder);
                if (!this.alive()) return false;
                view.pac(result).catch(() => {
                    // Dismissing feedback cannot undo PAC startup.
                });
                report("pac-started");
            } catch (error) {
                if (!this.alive()) return false;
                report("pac-failed");
                view.pac(undefined, error).catch(() => {
                    // A dismissed failure dialog does not retry startup.
                });
            }
        }
        const lightweight = platform.lightweight();
        const { hideTrayIcon, hideAfterStartup, profilePath } = state.read().settings;
        if (hideTrayIcon || lightweight || !hideAfterStartup) await ipc.invoke(IPC_CHANNELS.WINDOW_CONTROL, "show");
        if (!this.alive()) return false;
        state.profiles(profilePath || platform.join(folder, "profiles"));
        if (!state.read().devMode && !lightweight) {
            try {
                await configuration.randomizePorts(lightweight);
            } catch (_error) {
                // Startup retains configured ports when random allocation fails.
            }
            if (!this.alive()) return false;
        }
        const status = await services.serviceStatus();
        if (!this.alive()) return false;
        state.local(status !== services.activeStatus);
        return true;
    }
    dispose() {
        this.closed = true;
    }
}

module.exports = { HomeStartupEnvironment };
