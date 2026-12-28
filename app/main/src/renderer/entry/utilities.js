// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../shared/core/ipc/contracts");
const { ValueTools } = require("../../shared/core/runtime/value-tools");
const { buildTunConfig } = require("../features/tun/build-tun-config");
const { createNativeActions } = require("../features/renderer-ui/native-actions");

/**
 * @typedef {Omit<
 *     import("../features/renderer-ui/native-actions").NativeDependencies,
 *     "getSettings"
 * > & {
 *     platform: NodeJS.Platform;
 *     updateConfig: (
 *         key: Parameters<import("../core/native/core-config-client").CoreConfigClient["update"]>[1],
 *         value: unknown,
 *         expectedMixedPort?: number | "missing",
 *     ) => Promise<unknown>;
 *     path: import("../../shared/core/runtime/browser-path").BrowserPath;
 *     hashText: (text: string) => string;
 *     BigNumber: typeof import("bignumber.js").BigNumber;
 *     store: import("./runtime-types").DashboardStore;
 *     cache: import("../../shared/core/storage/json-cache").JsonCache;
 *     keys: typeof import("../features/settings/local-storage-keys").localStorageKeys;
 *     yaml: typeof import("yaml");
 * }} UtilityDependencies
 */
class RendererUtilities extends ValueTools {
    #deps;
    /** @type {string|null} */
    #previousVersion = null;
    /** @param {UtilityDependencies} deps */
    constructor(deps) {
        super(deps);
        this.#deps = deps;
        const actions = createNativeActions({ ...deps, getSettings: () => deps.store.state.app.settings });
        this.confirmOpenExternal = actions.confirmOpenExternal;
        this.notify = actions.notify;
        this.showMessageBox = actions.showMessageBox;
        // Page compositions pass these methods as standalone callbacks.
        this.delay = this.delay.bind(this);
        this.hashText = this.hashText.bind(this);
        this.cloneJson = this.cloneJson.bind(this);
        this.flattenValues = this.flattenValues.bind(this);
        this.formatBytes = this.formatBytes.bind(this);
        this.shortenText = this.shortenText.bind(this);
        this.buildTunConfig = this.buildTunConfig.bind(this);
        this.updateYaml = this.updateYaml.bind(this);
        this.isNewVersion = this.isNewVersion.bind(this);
        this.queryDns = this.queryDns.bind(this);
    }
    /** @param {import("../features/tun/build-tun-config").TunSettings} settings */
    buildTunConfig(settings, platform = this.#deps.platform, coreType = this.#deps.store.state.app.settings.proxyCore) {
        return buildTunConfig(settings, platform, coreType);
    }
    /** @param {string} file @param {Parameters<UtilityDependencies["updateConfig"]>[0]} key @param {unknown} value @param {number|"missing"} [expectedMixedPort] */
    async updateYaml(file, key, value, expectedMixedPort) {
        const { path, store } = this.#deps;
        if (path.resolve(file) !== path.resolve(store.state.app.clashPath, "config.yaml"))
            throw new Error("Unsupported renderer configuration file");
        return expectedMixedPort === undefined
            ? this.#deps.updateConfig(key, value)
            : this.#deps.updateConfig(key, value, expectedMixedPort);
    }
    async isNewVersion() {
        const { ipcRenderer, cache, keys } = this.#deps;
        const current = await ipcRenderer.invoke(IPC_CHANNELS.APP, "getVersion");
        if (this.#previousVersion === null) {
            this.#previousVersion = String(cache.get(keys.LAST_VERSION_CODE) || "");
            cache.put(keys.LAST_VERSION_CODE, current);
        }
        return this.#previousVersion !== current;
    }
    /** @param {string} name @param {string} type */
    async queryDns(name, type) {
        const api = this.#deps.store?.getters?.clashApi;
        if (!api || !api.isReady()) throw new Error("Clash Core is not ready");
        const response = await api.queryDns(name, type);
        return response == null ? undefined : response.data;
    }
}
/** @param {UtilityDependencies} dependencies */
function createRendererUtilities(dependencies) {
    return new RendererUtilities(dependencies);
}
module.exports = { RendererUtilities, createRendererUtilities };
