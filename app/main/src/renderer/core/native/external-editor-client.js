// @ts-check
"use strict";
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { bindClientMethods } = require("./client-support");
/** @typedef {{ipcRenderer: Pick<import("../../../shared/core/ipc/contracts").RendererIpc,"invoke">, getHome: () => string, activity?: ReturnType<typeof import("../../../shared/core/native/operation-activity").createOperationActivity>}} ExternalEditorDependencies */
class ExternalEditorClient {
    #deps;
    /** @param {ExternalEditorDependencies} dependencies */
    constructor(dependencies) {
        this.#deps = dependencies;
        bindClientMethods(this, ["edit", "cancel"]);
    }
    /** @param {"yaml" | "javascript" | "json" | "plaintext"} language @param {string} content @returns {Promise<string>} */
    async edit(language, content) {
        const release = this.#deps.activity?.begin();
        try {
            return await /** @type {Promise<string>} */ (
                this.#deps.ipcRenderer.invoke(IPC_CHANNELS.EXTERNAL_EDITOR, "edit", {
                    home: this.#deps.getHome(),
                    language,
                    content
                })
            );
        } finally {
            release?.();
        }
    }
    cancel() {
        return this.#deps.ipcRenderer.invoke(IPC_CHANNELS.EXTERNAL_EDITOR, "cancel").catch(() => {
            /* Cancellation is idempotent after the editor or renderer closes. */
        });
    }
}
/** @param {ExternalEditorDependencies} dependencies */
function createExternalEditorClient(dependencies) {
    return new ExternalEditorClient(dependencies);
}
module.exports = { ExternalEditorClient, createExternalEditorClient };
