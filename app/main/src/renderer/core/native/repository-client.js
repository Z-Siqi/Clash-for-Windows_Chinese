// @ts-check
"use strict";
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { bindClientMethods, unwrapResponse, responseRecord } = require("./client-support");
/** @typedef {import("../../../shared/core/ipc/contracts").ProfileEntry} ProfileEntry */
/** @typedef {import("../../../shared/core/ipc/contracts").ProfileList} ProfileList */
/** @typedef {ReturnType<typeof import("../../../shared/core/native/operation-activity").createOperationActivity>} OperationActivity */
/** @typedef {{ipcRenderer: Pick<import("../../../shared/core/ipc/contracts").RendererIpc,"invoke"|"on"|"removeListener">,getHome:()=>string,activity?:OperationActivity}} RepositoryDependencies */
/** @typedef {{ipcRenderer:Pick<import("../../../shared/core/ipc/contracts").RendererIpc,"invoke">,activity?:OperationActivity}} SettingsRepositoryDependencies */
class SettingsRepositoryClient {
    #deps;
    /** @param {SettingsRepositoryDependencies} dependencies */
    constructor(dependencies) {
        this.#deps = dependencies;
        bindClientMethods(this, ["loadAsync", "saveAsync"]);
    }
    /** @param {unknown} value @param {(language:unknown)=>unknown} [onProfileLanguage] */
    #settings(value, onProfileLanguage) {
        const result = responseRecord(value);
        if (result.language != null) onProfileLanguage?.(result.language);
        return /** @type {Record<string,unknown>} */ (result.settings);
    }
    /** @param {string} operation @param {Record<string,unknown>} request */
    async #async(operation, request) {
        const release = this.#deps.activity?.begin();
        try {
            return unwrapResponse(
                await this.#deps.ipcRenderer.invoke(IPC_CHANNELS.CFW_REPOSITORY, operation, request),
                "Application repository operation failed"
            );
        } finally {
            release?.();
        }
    }
    /** @param {string} home @param {(language:unknown)=>unknown} [onProfileLanguage] */
    async loadAsync(home, onProfileLanguage) {
        return this.#settings(await this.#async("settings-load", { home }), onProfileLanguage);
    }
    /** @param {string} home @param {Record<string,unknown>} settings @returns {Promise<void>} */
    async saveAsync(home, settings) {
        await this.#async("settings-save", { home, settings });
    }
}
class ProfilesRepositoryClient {
    #deps;
    /** @type {{ready:Promise<void>,close:()=>Promise<void>}|undefined} */
    #watch;
    /** @param {RepositoryDependencies} dependencies */
    constructor(dependencies) {
        this.#deps = dependencies;
        bindClientMethods(this, [
            "initialize",
            "loadAsync",
            "saveAsync",
            "removeAsync",
            "openDirectory",
            "readProfile",
            "writeProfile",
            "createLocal",
            "importDialog",
            "deleteProfile",
            "discardDownload",
            "openProfile",
            "revealProfile",
            "readDiff",
            "initializeDiff",
            "writeDiff",
            "deleteDiff",
            "watch",
            "modificationTimes"
        ]);
    }
    /** @template Result @param {string} operation @param {string} profilesPath @param {Record<string,unknown>} [extra] @returns {Promise<Result>} */
    async #index(operation, profilesPath, extra = {}) {
        const release = this.#deps.activity?.begin();
        try {
            return /** @type {Result} */ (
                unwrapResponse(
                    await this.#deps.ipcRenderer.invoke(IPC_CHANNELS.PROFILES_REPOSITORY, operation, {
                        home: this.#deps.getHome(),
                        profilesPath,
                        ...extra
                    }),
                    "Application repository operation failed"
                )
            );
        } finally {
            release?.();
        }
    }
    /** @template Result @param {string} operation @param {string} profilesPath @param {Record<string,unknown>} [extra] @returns {Promise<Result>} */
    async #files(operation, profilesPath, extra = {}) {
        // Cleanup must remain available while a directory transition freezes writes.
        const release = operation === "stop-watch" ? undefined : this.#deps.activity?.begin();
        try {
            return /** @type {Result} */ (
                unwrapResponse(
                    await this.#deps.ipcRenderer.invoke(IPC_CHANNELS.PROFILE_FILES, operation, {
                        home: this.#deps.getHome(),
                        profilesPath,
                        ...extra
                    }),
                    "Profile file operation failed"
                )
            );
        } finally {
            release?.();
        }
    }
    /** @param {string} profilesPath @param {{createDefault?:boolean}} [options] @returns {Promise<ProfileList>} */
    initialize(profilesPath, { createDefault = false } = {}) {
        return this.#index("initialize", profilesPath, { createDefault });
    }
    /** @param {string} profilesPath @returns {Promise<ProfileList>} */
    loadAsync(profilesPath) {
        return this.#index("load", profilesPath);
    }
    /** @param {string} profilesPath @param {ProfileList} profiles @returns {Promise<void>} */
    saveAsync(profilesPath, profiles) {
        return this.#index("save", profilesPath, { profiles });
    }
    /** @param {string} profilesPath @param {string} time @returns {Promise<ProfileList>} */
    removeAsync(profilesPath, time) {
        return this.#index("remove", profilesPath, { time });
    }
    /** @param {string} profilesPath @returns {Promise<string>} */
    openDirectory(profilesPath) {
        return this.#files("open-directory", profilesPath);
    }
    /** @param {string} profilesPath @param {string} time @returns {Promise<string>} */
    readProfile(profilesPath, time) {
        return this.#files("read-profile", profilesPath, { time });
    }
    /** @param {string} profilesPath @param {string} time @param {string} source @returns {Promise<void>} */
    writeProfile(profilesPath, time, source) {
        return this.#files("write-profile", profilesPath, { time, source });
    }
    /** @param {string} profilesPath @param {string} [sourceTime] @param {string} [source] @returns {Promise<string>} */
    createLocal(profilesPath, sourceTime, source) {
        return this.#files("create-local", profilesPath, { sourceTime, source });
    }
    /** @param {string} profilesPath @returns {Promise<ProfileEntry[]>} */
    importDialog(profilesPath) {
        return this.#files("import-dialog", profilesPath);
    }
    /** @param {string} profilesPath @param {string} time @returns {Promise<void>} */
    deleteProfile(profilesPath, time) {
        return this.#files("delete-profile", profilesPath, { time });
    }
    /** @param {string} profilesPath @param {string} time @returns {Promise<boolean>} */
    discardDownload(profilesPath, time) {
        return this.#files("discard-download", profilesPath, { time });
    }
    /** @param {string} profilesPath @param {string} time @returns {Promise<string>} */
    openProfile(profilesPath, time) {
        return this.#files("open-profile", profilesPath, { time });
    }
    /** @param {string} profilesPath @param {string} time @returns {Promise<void>} */
    revealProfile(profilesPath, time) {
        return this.#files("reveal-profile", profilesPath, { time });
    }
    /** @param {string} profilesPath @param {string} time @returns {Promise<{initialized:false}|{initialized:true,base:string,change:string}>} */
    readDiff(profilesPath, time) {
        return this.#files("read-diff", profilesPath, { time });
    }
    /** @param {string} profilesPath @param {string} time @returns {Promise<{initialized:true,base:string,change:string}>} */
    initializeDiff(profilesPath, time) {
        return this.#files("initialize-diff", profilesPath, { time });
    }
    /** @param {string} profilesPath @param {string} time @param {string} source @returns {Promise<void>} */
    writeDiff(profilesPath, time, source) {
        return this.#files("write-diff", profilesPath, { time, source });
    }
    /** @param {string} profilesPath @param {string} time @returns {Promise<void>} */
    deleteDiff(profilesPath, time) {
        return this.#files("delete-diff", profilesPath, { time });
    }
    /** @param {string} profilesPath @param {(filename:string)=>unknown} onChange */
    watch(profilesPath, onChange) {
        let closed = false;
        let started = false;
        // The host owns one watch per dashboard. Retire the previous watch
        // before starting a replacement, including when setup is still pending.
        const previous = this.#watch?.close();
        /** @type {import("../../../shared/core/ipc/contracts").IpcListener} */ const receive = (_event, filename) => {
            if (!closed && typeof filename === "string") onChange(filename);
        };
        this.#deps.ipcRenderer.on(IPC_CHANNELS.PROFILE_FILES_CHANGED, receive);
        const start = async () => {
            if (closed) return;
            await this.#files("watch", profilesPath);
            started = true;
        };
        const ready = (previous ? previous.then(start) : start()).then(() => undefined);
        ready.catch(() => {
            closed = true;
            this.#deps.ipcRenderer.removeListener(IPC_CHANNELS.PROFILE_FILES_CHANGED, receive);
        });
        /** @type {Promise<void> | undefined} */
        let closing;
        const watch = {
            ready,
            close: () => {
                if (closing) return closing;
                closed = true;
                this.#deps.ipcRenderer.removeListener(IPC_CHANNELS.PROFILE_FILES_CHANGED, receive);
                // Close after initialization acknowledges, even if the caller
                // leaves immediately. Otherwise a late setup could leak a watch.
                closing = ready.then(
                    () => (started ? this.#files("stop-watch", profilesPath).then(() => undefined) : undefined),
                    () => undefined
                );
                closing.catch(() => {
                    /* Main-process window teardown also retires owned watchers. */
                });
                return closing;
            }
        };
        this.#watch = watch;
        return watch;
    }

    /** @param {string} profilesPath @returns {Promise<Record<string,number>>} */
    modificationTimes(profilesPath) {
        return this.#files("modification-times", profilesPath);
    }
}
class RepositoryClients {
    settings;
    profiles;
    /** @param {RepositoryDependencies} dependencies */
    constructor(dependencies) {
        this.settings = Object.freeze(new SettingsRepositoryClient(dependencies));
        this.profiles = Object.freeze(new ProfilesRepositoryClient(dependencies));
    }
}
/** @param {RepositoryDependencies} dependencies */
function createRepositoryClients(dependencies) {
    return Object.freeze(new RepositoryClients(dependencies));
}
module.exports = { SettingsRepositoryClient, ProfilesRepositoryClient, RepositoryClients, createRepositoryClients };
