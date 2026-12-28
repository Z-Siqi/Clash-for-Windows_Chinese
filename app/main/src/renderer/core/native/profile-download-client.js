// @ts-check
"use strict";
const { RequestIds } = require("./request-ids");
const { profileSourceDigest } = require("../../../shared/core/storage/profile-source-digest");
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { createTranslator } = require("../../../shared/core/i18n/language");
const { downloadFailure } = require("../../../shared/core/network/profile-download-failure");
const { bindClientMethods, responseRecord } = require("./client-support");
/** @typedef {import("../../../shared/core/ipc/contracts").ProfileEntry} ProfileEntry */
/** @typedef {import("../../../shared/core/ipc/contracts").ProfileList} ProfileList */
/** @typedef {{url:string, directory:string, acceptedTime?:string,acceptedDigest?:string}} PendingImport */
/** @typedef {{id:number, directory:string, time:string, retired:boolean,metadata:string}} PendingUpdate */
/** @typedef {Record<string,unknown> & {success:boolean,message?:string,targetIndex?:number,targetTime?:string,cancelled?:boolean,code?:string,httpStatus?:number,matchesDownload?:(digest:string)=>boolean}} ProfileDownloadResult */
/** @typedef {{state:{app:{clashPath:string,profilesPath:string,profiles:ProfileList}},dispatch:(type:"ACCEPT_DOWNLOADED_PROFILE"|"PATCH_PROFILE",payload:{time?:string,patch?:Record<string,unknown>,profile?:ProfileEntry, matchesSource?:()=>boolean,current?:()=>boolean,sourceDigest?:string, onPublished?:(file:ProfileEntry)=>void})=>Promise<unknown>}} ProfileDownloadStore */
/**
 * @typedef {{
 *     ipcRenderer: Pick<import("../../../shared/core/ipc/contracts").RendererIpc, "invoke" | "send">;
 *     store: ProfileDownloadStore;
 *     discardDownload: (profilesPath: string, time: string) => Promise<boolean>;
 *     getLanguage: () => number;
 *     activity?: ReturnType<
 *         typeof import("../../../shared/core/native/operation-activity").createOperationActivity
 *     >;
 * }} ProfileDownloadDependencies
 */
class ProfileDownloadClient {
    #deps;
    #ids = new RequestIds();
    #active = 0;
    /** @type {Set<PendingImport>} */ #imports = new Set();
    /** @type {Set<PendingUpdate>} */ #updates = new Set();
    /** @type {(()=>void)[]} */ #waiting = [];
    /** @param {ProfileDownloadDependencies} dependencies */
    constructor(dependencies) {
        this.#deps = dependencies;
        bindClientMethods(this, ["downloadProfile"]);
    }
    async #acquire() {
        if (this.#active < 4) this.#active++;
        else await /** @type {Promise<void>} */ (new Promise((resolve) => this.#waiting.push(resolve)));
    }
    #release() {
        const next = this.#waiting.shift();
        if (next) next();
        else this.#active--;
    }
    /** @param {{url:string,time?:string,headersString?:string,cancelToken?:{promise?:PromiseLike<unknown>}}} request @returns {Promise<ProfileDownloadResult>} */
    async downloadProfile({ url, time, headersString = "", cancelToken }) {
        const releaseActivity = this.#deps.activity?.begin();
        const id = this.#ids.next();
        const { profilesPath, clashPath, profiles } = this.#deps.store.state.app;
        // A pasted URL may update an existing subscription only when unambiguous.
        const matches = time === undefined ? (profiles?.files ?? []).filter((file) => file.url === url) : [];
        const target = time ?? matches[0]?.time;
        const original = target === undefined ? undefined : profiles.files.find((file) => file.time === target);
        const savedHeaders = original?.headers ?? "";
        const metadata = JSON.stringify([original?.homeWeb, original?.subInfo]);
        const update =
            target === undefined ? undefined : { id, directory: profilesPath, time: target, retired: false, metadata };
        const matchesSource = () => {
            const app = this.#deps.store.state.app;
            if (update?.retired || app.profilesPath !== profilesPath || app.clashPath !== clashPath) return false;
            if (target === undefined) return true;
            const file = app.profiles.files.find((file) => file.time === target);
            return file?.url === url && (file.headers ?? "") === savedHeaders;
        };
        /** @type {PendingImport | undefined} */
        const pending = target === undefined ? { url, directory: profilesPath } : undefined;
        let confirmingMetadata = false,
            received = false,
            finished = false,
            started = false,
            cancelled = false;
        cancelToken?.promise?.then(() => {
            cancelled = true;
            if (started && !finished) this.#deps.ipcRenderer.send(IPC_CHANNELS.PROFILE_DOWNLOAD_CANCEL, id);
        });
        if (update) this.#updates.add(update);
        await this.#acquire();
        try {
            if (cancelled) throw new Error("Profile download cancelled");
            if (matches.length > 1) throw Object.assign(Error("Choose a profile"), { code: "CFW_PROFILE_AMBIGUOUS" });
            if (typeof savedHeaders !== "string") throw Error("Profile changed");
            // A pasted URL deliberately sends no saved account headers. The
            // separate comparison value only protects the queued host read.
            const headersDigest = target === undefined ? undefined : await profileSourceDigest(savedHeaders);
            if (cancelled || !matchesSource() || (time !== undefined && headersString !== savedHeaders))
                throw Error("Profile changed");
            started = true;
            if (pending) this.#imports.add(pending);
            const response = responseRecord(
                await this.#deps.ipcRenderer.invoke(IPC_CHANNELS.PROFILE_DOWNLOAD, {
                    id,
                    url,
                    headersString,
                    home: clashPath,
                    ...(target === undefined ? {} : { time: target, headersDigest }),
                    language: this.#deps.getLanguage()
                })
            );
            const result = /** @type {ProfileDownloadResult} */ (responseRecord(response.result));
            received = true;
            if (!matchesSource()) throw Error("Profile changed");
            if (!Array.isArray(response.mutations)) throw new Error("Invalid profile download response");
            if (result.success !== true) return downloadFailure(createTranslator(this.#deps.getLanguage()), result);
            let targetTime = target;
            for (const mutation of response.mutations) {
                const entry = responseRecord(mutation);
                if (entry.type !== "APPEND_PROFILE" && entry.type !== "CHANGE_PROFILE") continue;
                const payload = responseRecord(entry.payload);
                if (!payload.profile) continue;
                const rawProfile = responseRecord(payload.profile);
                if (typeof rawProfile.time !== "string") continue;
                const profile = /** @type {ProfileEntry} */ (rawProfile);
                try {
                    const app = this.#deps.store.state.app;
                    if (app.profilesPath !== profilesPath || app.clashPath !== clashPath)
                        throw Error("Profile directory changed");
                    if (target !== undefined && (entry.type !== "CHANGE_PROFILE" || profile.time !== target))
                        throw Error("Invalid profile update");
                    targetTime = profile.time;
                    confirmingMetadata = true;
                    const sourceDigest = response.sourceDigest;
                    if (typeof sourceDigest !== "string" || !/^[0-9a-f]{64}$/.test(sourceDigest))
                        throw Error("Unconfirmed profile update");
                    if (entry.type === "CHANGE_PROFILE") {
                        const current = app.profiles.files.find((file) => file.time === profile.time);
                        if (!update || !current || current.url !== url || profile.url !== url)
                            throw Error("Profile changed");
                        // An earlier reply may still be crossing IPC after a newer
                        // write completed, even when only usage figures changed.
                        for (const other of this.#updates)
                            if (other.id < id && other.directory === profilesPath && other.time === profile.time)
                                other.retired = true;
                        const saved = await this.#deps.store.dispatch("PATCH_PROFILE", {
                            time: profile.time,
                            ...(time === undefined ? {} : { expectedUrl: url }),
                            matchesSource,
                            sourceDigest,
                            current: () => {
                                const file = this.#deps.store.state.app.profiles.files.find(
                                    (item) => item.time === profile.time
                                );
                                return (
                                    matchesSource() &&
                                    update.metadata === JSON.stringify([file?.homeWeb, file?.subInfo])
                                );
                            },
                            // Only a confirmed write by this queue may advance
                            // a later request's baseline. A reload cannot.
                            onPublished: (file) => {
                                for (const other of this.#updates)
                                    if (
                                        other.id > id &&
                                        other.directory === profilesPath &&
                                        other.time === file.time &&
                                        other.metadata === update.metadata
                                    )
                                        other.metadata = JSON.stringify([file.homeWeb, file.subInfo]);
                            },
                            patch: {
                                ...(Object.hasOwn(profile, "subInfo") ? { subInfo: profile.subInfo } : {}),
                                ...(Object.hasOwn(profile, "homeWeb") ? { homeWeb: profile.homeWeb } : {})
                            }
                        });
                        if (saved === false || !matchesSource()) throw Error("Profile changed");
                    } else if (
                        await this.#deps.store.dispatch("ACCEPT_DOWNLOADED_PROFILE", {
                            profile,
                            time: profile.time,
                            sourceDigest,
                            matchesSource,
                            current: matchesSource
                        })
                    ) {
                        // Only another completed append can resolve a duplicate import.
                        // Editing an existing row's URL does not replace its file.
                        for (const other of this.#imports)
                            if (other !== pending && other.directory === profilesPath && other.url === profile.url) {
                                other.acceptedTime = profile.time;
                                other.acceptedDigest = sourceDigest;
                            }
                    }
                    confirmingMetadata = false;
                } finally {
                    // The store serializes appends. A duplicate URL or a failed save may
                    // leave this worker's new file outside the published index.
                    if (
                        entry.type === "APPEND_PROFILE" &&
                        profilesPath &&
                        !this.#deps.store.state.app.profiles.files.some((file) => file.time === profile.time)
                    ) {
                        try {
                            await this.#deps.discardDownload(profilesPath, profile.time);
                        } catch {
                            // Preserve the download outcome. Unknown files must never be removed by a later directory scan.
                        }
                    }
                }
            }
            if (result.success) {
                const app = this.#deps.store.state.app;
                if (app.profilesPath !== profilesPath || app.clashPath !== clashPath)
                    throw Error("Profile directory changed");
                const files = app.profiles.files;
                let index = files.findIndex((file) => file.time === targetTime && file.url === url);
                if (index < 0 && pending?.acceptedTime && files.filter((file) => file.url === url).length === 1)
                    index = files.findIndex((file) => file.time === pending.acceptedTime && file.url === url);
                if (index < 0)
                    throw Object.assign(Error("Profile changed"), {
                        code: pending ? "CFW_PROFILE_AMBIGUOUS" : "CFW_PROFILE_TARGET_CHANGED"
                    });
                result.targetIndex = index;
                result.targetTime = files[index].time;
                // Keep the comparison value out of serializable feedback and
                // never transfer it to a different concurrent import.
                const digest = targetTime === result.targetTime ? response.sourceDigest : pending?.acceptedDigest;
                if (typeof digest === "string" && /^[0-9a-f]{64}$/.test(digest))
                    result.matchesDownload = (value) => value === digest;
            }
            return result;
        } catch (error) {
            if (target !== undefined && !matchesSource()) cancelled = true;
            const detail = error && typeof error === "object" ? /** @type {{code?:unknown}} */ (error) : {};
            const uncertain = started && !received && detail.code === undefined;
            return {
                cancelled,
                ...(!cancelled && target && (confirmingMetadata || uncertain) ? { targetTime: target } : {}),
                ...downloadFailure(createTranslator(this.#deps.getLanguage()), {
                    code: confirmingMetadata
                        ? "CFW_PROFILE_METADATA_UNCONFIRMED"
                        : uncertain
                          ? "CFW_PROFILE_DOWNLOAD_UNCONFIRMED"
                          : detail.code,
                    cancelled
                })
            };
        } finally {
            finished = true;
            if (pending) this.#imports.delete(pending);
            if (update) this.#updates.delete(update);
            this.#release();
            releaseActivity?.();
        }
    }
}
/** @param {ProfileDownloadDependencies} dependencies */
function createProfileDownloadClient(dependencies) {
    return new ProfileDownloadClient(dependencies);
}
module.exports = { ProfileDownloadClient, createProfileDownloadClient };
