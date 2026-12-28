// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");

const { normalizeRoutingMode } = require("../../../shared/core/clash-core/core-capabilities");
const { readStableProfileState } = require("../../../shared/core/network/profile-refresh-state");

/** @typedef {{getConfig: () => Promise<{status: number, data: {mode?: string}}>, patchConfig: (patch: {mode: string}) => Promise<{status: number}>}} RoutingClient */
/** @typedef {{commit: (name: "CHANGE_MODE", payload: {mode?: string}) => void, getters: {clashApi?: RoutingClient}, state: {settings: {proxyCore?: string},profilesPath?:string,profiles?:import("../../../shared/core/ipc/contracts").ProfileList}}} RoutingContext */
/** @typedef {{host: Pick<import("../../../shared/core/ipc/contracts").RendererIpc, "invoke">, paths: {join: (...parts: string[]) => string}}} ApplicationActionDependencies */

// Vuex adapts these methods; the owner publishes routing state only after the
// semantic controller client confirms it. Core support policy stays shared.
class ApplicationActions {
    #host;
    #paths;
    #modeRevision = 0;
    #writingMode = false;
    /** @param {ApplicationActionDependencies} dependencies */
    constructor({ host, paths }) {
        this.#host = host;
        this.#paths = paths;
    }
    /** @param {RoutingContext} context */
    async getMode({ commit, getters, state }) {
        const api = getters.clashApi;
        if (!api || this.#writingMode) return;
        const revision = ++this.#modeRevision;
        const { profilesPath, profiles } = state;
        const time = profiles?.files[profiles.index]?.time;
        const current = () =>
            revision === this.#modeRevision &&
            api === getters.clashApi &&
            profilesPath === state.profilesPath &&
            profiles === state.profiles &&
            time === profiles?.files[profiles.index]?.time;
        // Route changes can request mode while Core is still applying a profile.
        const response = await readStableProfileState(api, async () => {
            if (current()) return api.getConfig().catch(() => undefined);
        });
        if (current() && response?.status === 200) commit("CHANGE_MODE", { mode: response.data.mode });
    }
    /** @param {RoutingContext} context @param {{mode: string,current?:()=>boolean}} payload */
    async setMode({ commit, getters, state }, { mode, current }) {
        const api = getters.clashApi;
        if (!api || this.#writingMode || current?.() === false) return false;
        const supportedMode = normalizeRoutingMode(state.settings.proxyCore, mode);
        this.#modeRevision++;
        this.#writingMode = true;
        try {
            const response = await api.patchConfig({ mode: supportedMode }).catch(() => undefined);
            if (api !== getters.clashApi || current?.() === false) return false;
            if (response?.status === 204) commit("CHANGE_MODE", { mode: supportedMode });
            return response?.status === 204;
        } finally {
            this.#writingMode = false;
        }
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
