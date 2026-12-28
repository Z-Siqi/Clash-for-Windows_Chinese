// @ts-check
"use strict";

const { parseControllerPort } = require("../../../shared/core/network/clash-clients");
const { resolveCoreBinaryPath } = require("../../../shared/core/clash-core/core-selection");
const { createTranslator } = require("../../../shared/core/i18n/language");
const { localizeMenuItems } = require("./menu-items");

/**
 * @typedef {ReturnType<typeof import("./state").createAppState>} AppState
 * @typedef {{resourcesPath:string,filesPath:string,controllerPort:number}} GetterValues
 * @typedef {{path:Pick<typeof import("node:path"),"join"|"dirname">,platform:NodeJS.Platform,arch:NodeJS.Architecture,
 * cache:{get:(key:string)=>unknown},keys:Record<"MENU_ITEM_ORDER",string>,
 * trim:(value:string,chars:string)=>string,labels?:import("../../../shared/core/i18n/language").TranslationClient,
 * controllerApi:ReturnType<typeof import("../../core/native/clash-api-client").createClashApiClient>,
 * controllerStreams:ReturnType<typeof import("../../core/native/core-stream-client").createCoreStreamClient>}} GetterDependencies
 */
class ApplicationGetters {
    #deps;
    /** @param {GetterDependencies} dependencies */
    constructor({ labels = createTranslator(), ...dependencies }) {
        this.#deps = { ...dependencies, labels };
    }
    /** @param {AppState} state */
    mixedPort(state) {
        return state.confData["mixed-port"] || 0;
    }
    /** @param {AppState} state */
    controllerPort(state) {
        return parseControllerPort(state.confData["external-controller"]);
    }
    /** @param {AppState} state */
    secret(state) {
        return state.confData.secret === undefined ? "" : state.confData.secret;
    }
    /** @param {AppState} state */
    resourcesPath(state) {
        const { path, platform } = this.#deps;
        return state.isDevMode || state.exePath === ""
            ? ""
            : path.join(path.dirname(state.exePath), platform === "darwin" ? "../Resources" : "./resources");
    }
    /** @param {AppState} _state @param {GetterValues} getters */
    filesPath(_state, getters) {
        const { path } = this.#deps;
        return getters.resourcesPath !== "" ? path.join(getters.resourcesPath, "static/files") : "static/files";
    }
    /** @param {AppState} state @param {GetterValues} getters */
    clashBinaryPath(state, getters) {
        const { path, platform, arch } = this.#deps;
        return resolveCoreBinaryPath({
            path,
            filesPath: getters.filesPath,
            platform,
            arch,
            coreType: state.settings.proxyCore
        });
    }
    /** @param {AppState} state */
    theme(state) {
        if (Object.keys(state.settings).length === 0) return "unknown";
        return state.settings.systemTheme
            ? state.shouldUseDarkTheme
                ? "dark"
                : "light"
            : ["light", "dark", "mc", "2077"][state.settings.theme === undefined ? 0 : state.settings.theme];
    }
    /** @param {AppState} state */
    menuItemsWithOrder(state) {
        const { cache, keys, labels } = this.#deps;
        const saved = cache.get(keys.MENU_ITEM_ORDER);
        const order = Array.isArray(saved) ? saved.filter((item) => typeof item === "string") : [];
        return localizeMenuItems(state.menuItems, labels, order);
    }
    /** @param {AppState} state */
    fontFamily(state) {
        const { trim } = this.#deps;
        const names = (state.settings.fontFamily || "").split(",").map((name) => `"${trim(name, ' "')}"`);
        const fonts = `${names.join(",")}, "Microsoft Yahei", "PingFang SC", "system-ui", 微软雅黑`;
        return state.settings.useSystemEmoji ? fonts : `${fonts}, "TwemojiMozilla"`;
    }
    bindings() {
        const { controllerApi, controllerStreams } = this.#deps;
        // Both legacy keys depend on the configured port. The semantic API below is always available.
        const configuredClient = (/** @type {AppState} */ _state, /** @type {GetterValues} */ getters) =>
            getters.controllerPort > 0 ? controllerApi : null;
        return {
            mixedPort: this.mixedPort.bind(this),
            controllerPort: this.controllerPort.bind(this),
            secret: this.secret.bind(this),
            clashAxiosClient: configuredClient,
            clashGotClient: configuredClient,
            clashWSClient: () => controllerStreams,
            clashApi: () => controllerApi,
            resourcesPath: this.resourcesPath.bind(this),
            filesPath: this.filesPath.bind(this),
            clashBinaryPath: this.clashBinaryPath.bind(this),
            theme: this.theme.bind(this),
            menuItemsWithOrder: this.menuItemsWithOrder.bind(this),
            fontFamily: this.fontFamily.bind(this)
        };
    }
}
/** @param {GetterDependencies} dependencies */
function createAppGetters(dependencies) {
    return new ApplicationGetters(dependencies).bindings();
}
module.exports = { ApplicationGetters, createAppGetters };
