// @ts-check
"use strict";

const { getRendererTrayIcon } = require("../features/tray/renderer-tray-icon");
const { createAutoLaunch } = require("../../shared/features/application/set-auto-launch");
const { removeEmoji } = require("../../shared/core/text/remove-emoji");
const { prepareDisconnectCleanup } = require("../features/connections/disconnect-cleanup");

/**
 * @typedef {Pick<
 *     import("./runtime-types").Runtime,
 *     "systemProxy" | "logger" | "path" | "staticRoot"
 * > & {
 *     platform: string;
 *     ipcRenderer: import("./runtime-types").Runtime["electron"]["ipcRenderer"];
 *     modifyState: import("./runtime-types").RuntimeOptions["modifyState"];
 *     status: typeof import("../features/application-state/status").proxyStatus;
 * }} CapabilityDependencies
 */
class RendererCapabilities {
    #deps;
    /** @type {import("./runtime-types").DashboardStore|undefined} */
    #store;
    /** @type {Promise<unknown>} */
    #proxyQueue = Promise.resolve();
    /** @param {CapabilityDependencies} dependencies */
    constructor(dependencies) {
        this.#deps = dependencies;
        this.install = this.install.bind(this);
    }
    #storeInstance() {
        if (!this.#store) throw Error("Renderer plugin has not been installed");
        return this.#store;
    }
    /** @param {boolean} enabled */
    #publish(enabled) {
        const { status } = this.#deps;
        this.#storeInstance().commit("CHANGE_STATUS", { status: enabled ? status.SYSTEM_PROXY : status.DEFAULT });
    }
    /** @param {boolean} enabled */
    #setSystemProxy(enabled) {
        const apply = async () => {
            const store = this.#storeInstance();
            const cleanup = await prepareDisconnectCleanup({
                api: store.getters.clashApi,
                settings: store.state.app.settings,
                disconnecting: enabled === false && store.state.app.isSystemProxyOn === true,
                scope: "system",
                includeSocks: this.#deps.platform === "darwin",
                onError: () =>
                    this.#deps.logger?.warn?.("Could not close all existing connections after disabling the proxy")
            });
            const success = await this.#deps.systemProxy.set({
                enabled,
                mixedPort: store.getters.mixedPort,
                innerServerPort: store.state.app.innerServerPort
            });
            if (success) this.#publish(enabled);
            await cleanup(success);
            return success;
        };
        const result = this.#proxyQueue.then(apply, apply);
        this.#proxyQueue = result.catch(() => {
            /* The caller receives the failure and later changes can still proceed. */
        });
        return result;
    }
    /** @param {import("vue").App} app @param {{store:import("./runtime-types").DashboardStore}} options */
    install(app, { store }) {
        this.#store = store;
        const { status, modifyState, staticRoot, path } = this.#deps;
        app.config.globalProperties.$removeEmoji = removeEmoji;
        app.config.globalProperties.$setAutoLaunch = createAutoLaunch(this.#deps);
        app.config.globalProperties.$setSystemProxy = (/** @type {boolean} */ enabled) => this.#setSystemProxy(enabled);
        app.config.globalProperties.$getSystemProxyStatus = async () => {
            const enabled = await this.#deps.systemProxy.getStatus();
            this.#publish(enabled);
            return enabled;
        };
        app.config.globalProperties.$getTrayIcon = (/** @type {boolean} */ enabled, mode = "rule") =>
            getRendererTrayIcon({
                path,
                staticRoot,
                clashPath: store.state.app.clashPath,
                settings: store.state.app.settings,
                isTun: modifyState.isTun,
                isMixin: modifyState.isMixin,
                enabled,
                mode
            });
    }
}
/** @param {CapabilityDependencies} dependencies */
function createRendererCapabilities(dependencies) {
    return new RendererCapabilities(dependencies);
}
module.exports = { RendererCapabilities, createRendererCapabilities };
