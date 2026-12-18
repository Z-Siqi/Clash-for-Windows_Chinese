// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");

const { normalizeRoutingMode } = require("../../../shared/core/clash-core/core-capabilities");

/** @typedef {{getConfig: () => Promise<{status: number, data: {mode?: string}}>, patchConfig: (patch: {mode: string}) => Promise<{status: number}>}} RoutingClient */
/** @typedef {{commit: (name: "CHANGE_MODE", payload: {mode?: string}) => void, getters: {clashApi?: RoutingClient}, state: {settings: {proxyCore?: string}}}} RoutingContext */
/** @typedef {{host: Pick<import("../../../shared/core/ipc/contracts").RendererIpc, "invoke">, paths: {join: (...parts: string[]) => string}}} ApplicationActionDependencies */

// Vuex adapts these methods; the owner publishes routing state only after the
// semantic controller client confirms it. Core support policy stays shared.
class ApplicationActions {
    #host;
    #paths;
    /** @param {ApplicationActionDependencies} dependencies */
    constructor({ host, paths }) {
        this.#host = host;
        this.#paths = paths;
    }
    /** @param {Pick<RoutingContext, "commit" | "getters">} context */
    async getMode({ commit, getters }) {
        if (!getters.clashApi) return;
        const response = await getters.clashApi.getConfig().catch(() => {
            // An offline Core preserves the last confirmed mode.
        });
        if (response?.status === 200) commit("CHANGE_MODE", { mode: response.data.mode });
    }
    /** @param {RoutingContext} context @param {{mode: string}} payload */
    async setMode({ commit, getters, state }, { mode }) {
        if (!getters.clashApi) return false;
        const supportedMode = normalizeRoutingMode(state.settings.proxyCore, mode);
        const response = await getters.clashApi.patchConfig({ mode: supportedMode }).catch(() => {
            // A rejected write cannot become the visible mode.
        });
        if (response?.status === 204) commit("CHANGE_MODE", { mode: supportedMode });
        return response?.status === 204;
    }
    /** @param {"cfw-parser.log" | "cfw-script.log"} name */
    async logPath(name) {
        const directory = await this.#host.invoke(IPC_CHANNELS.APP, "getPath", "temp");
        if (typeof directory !== "string") throw new Error("Temporary application directory is unavailable");
        return this.#paths.join(directory, name);
    }
    getParserLogPath() {
        return this.logPath("cfw-parser.log");
    }
    getScriptLogPath() {
        return this.logPath("cfw-script.log");
    }
    bindings() {
        return {
            getMode: this.getMode.bind(this),
            setMode: this.setMode.bind(this),
            getParserLogPath: this.getParserLogPath.bind(this),
            getScriptLogPath: this.getScriptLogPath.bind(this)
        };
    }
}

/** @param {{path: ApplicationActionDependencies["paths"], ipcRenderer: ApplicationActionDependencies["host"]}} dependencies */
function createAppActions({ path, ipcRenderer }) {
    return new ApplicationActions({ host: ipcRenderer, paths: path }).bindings();
}

module.exports = { ApplicationActions, createAppActions };
