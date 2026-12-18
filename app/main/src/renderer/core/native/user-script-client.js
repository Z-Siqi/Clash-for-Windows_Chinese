// @ts-check
"use strict";
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { bindClientMethods, responseRecord } = require("./client-support");
const PROFILE_SCRIPT = Symbol("profile-script"),
    PROXY_SCRIPT = Symbol("proxy-script");
/** @typedef {{ipcRenderer:Pick<import("../../../shared/core/ipc/contracts").RendererIpc,"invoke">,getHome:()=>string,onError:()=>unknown,onUnavailable?:(status:string)=>unknown}} UserScriptDependencies */
class UserScriptClient {
    #deps;
    /** @param {UserScriptDependencies} dependencies */
    constructor({
        onUnavailable = () => {
            /* Availability feedback is optional for script-only callers. */
        },
        ...dependencies
    }) {
        this.#deps = { ...dependencies, onUnavailable };
        bindClientMethods(this, ["run"]);
    }
    /** @param {unknown} payload @param {symbol} type */
    async run(payload, type) {
        const scriptType = type === PROFILE_SCRIPT ? "profile" : type === PROXY_SCRIPT ? "proxy" : null;
        if (!scriptType) return;
        try {
            const raw = await this.#deps.ipcRenderer.invoke(IPC_CHANNELS.USER_SCRIPT, {
                home: this.#deps.getHome(),
                scriptType,
                payload
            });
            if (raw) {
                const result = responseRecord(raw);
                if (typeof result.actionScriptStatus === "string")
                    await this.#deps.onUnavailable(result.actionScriptStatus);
            }
        } catch (_error) {
            this.#deps.onError();
        }
    }
}
/** @param {UserScriptDependencies} dependencies */
function createUserScriptClient(dependencies) {
    return new UserScriptClient(dependencies);
}
module.exports = { UserScriptClient, createUserScriptClient, PROFILE_SCRIPT, PROXY_SCRIPT };
