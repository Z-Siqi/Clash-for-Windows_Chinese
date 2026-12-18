// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { supportsScriptMode } = require("../../../shared/core/clash-core/core-capabilities");

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function mapping(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
}

/** @typedef {{shortcutScriptMode?: string, unsafeURLsText?: string, unsafeURLOriginsText?: string, allowHttpExternalLinks?: boolean}} DesktopObservedSettings */
/**
 * @typedef {object} DesktopObserverDependencies
 * @property {{read: () => {controller: number, secret: string, settings: DesktopObservedSettings, menuItems: Array<{path: string}>, mode: string}, route: (path: string) => void, clearUpdateFailures: () => void, menu: (items: Array<{path: string}>) => void}} state
 * @property {{publishOperation: () => void, tray: () => void, proxyReset: () => unknown, rebindScript: (shortcut?: string) => unknown, mode: (mode: string) => unknown, clearAds: () => void}} actions
 * @property {{font: (family: string) => void}} view
 * @property {{pauseAll: () => void, resumeAll: () => void}} scheduler
 * @property {Pick<import("../../../shared/core/ipc/contracts").RendererIpc, "send" | "invoke">} ipc
 * @property {{parse: (source: string) => unknown}} yaml
 * @property {string | number | symbol} systemProxyStatus
 */

class HomeDesktopObservers {
    /** @param {DesktopObserverDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
        this.closed = false;
    }
    /** @param {unknown} _value */
    busyChanged(_value) {
        if (!this.closed) this.dependencies.actions.publishOperation();
    }
    /** @param {unknown} value */
    routeChanged(value) {
        if (this.closed || !value || typeof value !== "object" || !("path" in value)) return;
        if (typeof value.path === "string") this.dependencies.state.route(value.path);
        if (value.path === "/home/server") this.dependencies.state.clearUpdateFailures();
    }
    /** @param {unknown} value */
    visibilityChanged(value) {
        if (this.closed) return;
        if (value) this.dependencies.scheduler.resumeAll();
        else this.dependencies.scheduler.pauseAll();
    }
    /** The semantic IPC client owns request activity; Home only publishes connection changes. */
    controllerChanged() {
        if (this.closed) return;
        const snapshot = this.dependencies.state.read();
        if (snapshot.controller > 0)
            this.dependencies.ipc.send(IPC_CHANNELS.CLASH_CORE_INFO, {
                port: snapshot.controller,
                secret: snapshot.secret
            });
    }
    /** @param {unknown} value */
    statusChanged(value) {
        if (this.closed) return;
        this.dependencies.actions.tray();
        this.dependencies.ipc.send(IPC_CHANNELS.SYSTEM_PROXY_CHANGED, value === this.dependencies.systemProxyStatus);
    }
    /** @param {unknown} value */
    async trayVisibilityChanged(value) {
        if (this.closed) return;
        await this.dependencies.ipc.invoke(IPC_CHANNELS.TRAY_CREATE_DESTROY, value ? "destroy" : "create");
        if (!this.closed) this.dependencies.actions.tray();
    }
    /** @param {unknown} value */
    trayStyleChanged(value) {
        if (!this.closed)
            return this.dependencies.ipc.invoke(IPC_CHANNELS.TRAY_PROXIES_STYLE, typeof value === "number" ? value : 0);
    }
    /** @param {unknown} value */
    trayIndicatorChanged(value) {
        if (!this.closed) return this.dependencies.ipc.invoke(IPC_CHANNELS.TRAY_PROXIES_ICON, value === true);
    }
    /** @param {unknown} _value */
    trayChanged(_value) {
        if (!this.closed) this.dependencies.actions.tray();
    }
    /** @param {unknown} value */
    coreChanged(value) {
        if (this.closed || (value !== "clash" && value !== "mihomo")) return;
        const { ipc, state, actions } = this.dependencies;
        ipc.send(IPC_CHANNELS.CORE_TYPE_CHANGED, value);
        const rebind = actions.rebindScript(state.read().settings.shortcutScriptMode);
        const switchMode =
            !supportsScriptMode(value) && state.read().mode === "script" ? actions.mode("rule") : undefined;
        return Promise.all([rebind, switchMode]);
    }
    /** @param {unknown} value */
    fontChanged(value) {
        if (!this.closed) this.dependencies.view.font(typeof value === "string" ? value : "");
    }
    /** @param {unknown} _value */
    proxyChanged(_value) {
        if (!this.closed) return this.dependencies.actions.proxyReset();
    }
    /** @param {unknown} enabled */
    dhcpChanged(enabled) {
        if (this.closed) return;
        const { state } = this.dependencies;
        const items = state.read().menuItems;
        if (enabled) {
            if (!items.some((item) => item.path === "/home/router")) state.menu([...items, { path: "/home/router" }]);
        } else state.menu(items.filter((item) => item.path !== "/home/router"));
    }
    /** @param {unknown} value */
    adsChanged(value) {
        if (!this.closed && value !== false) this.dependencies.actions.clearAds();
    }
    /** @param {string | undefined} source @param {"urls" | "origins"} key */
    exceptions(source, key) {
        if (!source) return [];
        try {
            const document = this.dependencies.yaml.parse(source);
            const values = mapping(document) ? document[key] : undefined;
            return Array.isArray(values) ? values.filter((value) => typeof value === "string") : [];
        } catch (_error) {
            return []; // Malformed preferences fail closed independently for each allow-list.
        }
    }
    /** @param {unknown} _value */
    certificateChanged(_value) {
        if (this.closed) return;
        const { settings } = this.dependencies.state.read();
        this.dependencies.ipc.send(
            IPC_CHANNELS.SET_ALLOW_UNSAFE_URLS,
            this.exceptions(settings.unsafeURLsText, "urls"),
            this.exceptions(settings.unsafeURLOriginsText, "origins"),
            settings.allowHttpExternalLinks === true
        );
    }
    dispose() {
        if (this.closed) return;
        this.closed = true;
    }
}

module.exports = { HomeDesktopObservers };
