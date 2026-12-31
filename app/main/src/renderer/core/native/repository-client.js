// @ts-check
"use strict";
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { profileSourceDigest } = require("../../../shared/core/storage/profile-source-digest");
const { bindClientMethods, unwrapResponse, responseRecord } = require("./client-support");
const { RequestIds } = require("./request-ids");
/** @typedef {{id:number,observed:boolean,replacementPending?:boolean,state:"writing"|"written"|"queued",claim:()=>boolean}} EditorWrite */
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
    /** @param {string} home @param {(language:unknown)=>unknown} [onProfileLanguage] @param {boolean} [requireReadable] */
    async loadAsync(home, onProfileLanguage, requireReadable) {
        return this.#settings(
            await this.#async("settings-load", requireReadable ? { home, requireReadable } : { home }),
            onProfileLanguage
        );
    }
    /** @param {string} home @param {Record<string,unknown>} settings @param {boolean} [createOnly] @returns {Promise<void>} */
    async saveAsync(home, settings, createOnly) {
        await this.#async("settings-save", createOnly ? { home, settings, createOnly } : { home, settings });
    }
}
class ProfilesRepositoryClient {
    #deps;
    #editIds = new RequestIds();
    /** @type {{ready:Promise<void>,close:()=>Promise<void>,directory:string,edits:Map<string,EditorWrite>,onChange:(filename:string,shouldApply?:()=>boolean)=>unknown}|undefined} */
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
            "reviewProfile",
            "writeProfile",
            "claimEdit",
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
    /** @template Result @param {string} operation @param {string} profilesPath @param {Record<string,unknown>} [extra] @param {string} [expectedSource] @returns {Promise<Result>} */
    async #files(operation, profilesPath, extra = {}, expectedSource) {
        // Cleanup must remain available while a directory transition freezes writes.
        const release = operation === "stop-watch" ? undefined : this.#deps.activity?.begin();
        try {
            const home = this.#deps.getHome();
            if (expectedSource !== undefined) {
                extra = { ...extra, expectedDigest: await profileSourceDigest(expectedSource) };
                if (home !== this.#deps.getHome()) throw Error("Profile directory changed");
            }
            return /** @type {Result} */ (
                unwrapResponse(
                    await this.#deps.ipcRenderer.invoke(IPC_CHANNELS.PROFILE_FILES, operation, {
                        home,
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
    /** @param {string} profilesPath @param {ProfileList} profiles @param {import("../../../shared/features/profiles/profiles-repository").PreviousSelection} [previous] @returns {Promise<void>} */
    saveAsync(profilesPath, profiles, previous) {
        return this.#index("save", profilesPath, previous === undefined ? { profiles } : { profiles, previous });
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
    /** @param {string} profilesPath @param {string} time @param {string} [version] */
    async reviewProfile(profilesPath, time, version) {
        const value = await this.#files("read-profile", profilesPath, { time, review: version ?? true });
        if (value === null && version) return null;
        const file = responseRecord(value);
        if (typeof file.unavailable === "string" && /^[0-9a-f]{64}$/.test(file.unavailable))
            return { unavailable: file.unavailable };
        if (
            typeof file.source !== "string" ||
            typeof file.version !== "string" ||
            !/^[0-9a-f]{64}$/.test(file.version) ||
            typeof file.writeVersion !== "string" ||
            !/^[0-9a-f]{64}$/.test(file.writeVersion)
        )
            throw Error("Invalid profile review");
        return { source: file.source, version: file.version, writeVersion: file.writeVersion };
    }
    /** @param {string} profilesPath @param {string} time @param {string} source @param {"editor"} [origin] @param {string} [expectedSource] @returns {Promise<void>} */
    async writeProfile(profilesPath, time, source, origin, expectedSource) {
        const watch = this.#watch;
        if (origin !== "editor" || !watch || watch.directory !== profilesPath)
            return this.#files("write-profile", profilesPath, { time, source }, expectedSource);
        // Either the graphical editor's completion or the native event may
        // arrive first. A missing completion leaves the event free to apply.
        let applied = false;
        /** @type {EditorWrite} */
        const edit = {
            id: this.#editIds.next(),
            observed: false,
            state: "writing",
            claim() {
                if (applied) return false;
                applied = true;
                return true;
            }
        };
        watch.edits.set(time, edit);
        try {
            await this.#files("write-profile", profilesPath, { time, source, editId: edit.id }, expectedSource);
            edit.state = "written";
        } catch (error) {
            if (watch.edits.get(time) === edit) watch.edits.delete(time);
            throw error;
        }
    }
    /** @param {string} profilesPath @param {string} time @param {"leave"} [reason] */
    claimEdit(profilesPath, time, reason) {
        const watch = this.#watch;
        const edit = watch?.directory === profilesPath ? watch.edits.get(time) : undefined;
        if (reason === "leave") return edit?.state === "queued" && edit.claim();
        if (!watch || !edit) return true;
        // Use the monitor's existing per-file debounce for both signals.
        // Another editor may have replaced the file before the native event
        // arrives. An immediate reload here would apply that replacement twice.
        if (edit.state === "written") {
            edit.state = "queued";
            if (!edit.observed) watch.onChange(time, edit.claim);
        }
        return false;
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
    /** @param {string} profilesPath @param {(filename:string,shouldApply?:()=>boolean)=>unknown} onChange */
    watch(profilesPath, onChange) {
        let closed = false;
        let started = false;
        // The host owns one watch per dashboard. Retire the previous watch
        // before starting a replacement, including when setup is still pending.
        const previous = this.#watch?.close();
        /** @type {Map<string,EditorWrite>} */
        const edits = new Map();
        /** @type {import("../../../shared/core/ipc/contracts").IpcListener} */ const receive = (
            _event,
            filename,
            kind,
            replacedEdit
        ) => {
            if (!closed && typeof filename === "string") {
                const edit = edits.get(filename);
                if (
                    edit &&
                    ((kind === "replaced-edit" && edit.id === replacedEdit) ||
                        (kind === undefined && edit.replacementPending))
                ) {
                    // A plain event alone may predate the write. Within a
                    // confirmed replacement burst only the last callback runs.
                    edit.replacementPending = true;
                    onChange(filename, () => {
                        edit.replacementPending = false;
                        edit.observed = true;
                        edit.claim();
                        return true;
                    });
                    return;
                }
                // A later event supersedes an observed save, even if the editor
                // is still waiting for its reply. Unknown edits still refresh.
                if (edit && edit.id === kind) edit.observed = true;
                else if (edit?.observed || edit?.state === "queued") edit.claim();
                onChange(
                    filename,
                    kind === "download" ? () => false : edit && edit.id === kind ? edit.claim : undefined
                );
            }
        };
        const start = async () => {
            if (closed) return;
            // Events carry no directory. Subscribe after the old stop but
            // before requesting the new watch, which can notify before ready.
            this.#deps.ipcRenderer.on(IPC_CHANNELS.PROFILE_FILES_CHANGED, receive);
            await this.#files("watch", profilesPath);
            started = true;
        };
        const ready = (previous ? previous.then(start) : start()).then(() => undefined);
        ready.catch(() => {
            closed = true;
            watch.directory = "";
            edits.clear();
            this.#deps.ipcRenderer.removeListener(IPC_CHANNELS.PROFILE_FILES_CHANGED, receive);
        });
        /** @type {Promise<void> | undefined} */
        let closing;
        const watch = {
            directory: profilesPath,
            edits,
            onChange,
            ready,
            close: () => {
                if (closing) return closing;
                closed = true;
                watch.directory = "";
                edits.clear();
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
