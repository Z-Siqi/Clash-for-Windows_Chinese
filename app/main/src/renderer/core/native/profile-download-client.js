// @ts-check
"use strict";
const { RequestIds } = require("./request-ids");
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { createTranslator } = require("../../../shared/core/i18n/language");
const { bindClientMethods, responseRecord } = require("./client-support");
/** @typedef {import("../../../shared/core/ipc/contracts").ProfileEntry} ProfileEntry */
/** @typedef {import("../../../shared/core/ipc/contracts").ProfileList} ProfileList */
/** @typedef {Record<string,unknown> & {success:boolean,message?:string,targetIndex?:number,targetTime?:string,cancelled?:boolean,code?:string}} ProfileDownloadResult */
/** @typedef {{state:{app:{clashPath:string,profilesPath:string,profiles:ProfileList}},dispatch:(type:"ACCEPT_DOWNLOADED_PROFILE"|"PATCH_PROFILE",payload:{time?:string,patch?:Record<string,unknown>,profile?:ProfileEntry})=>Promise<unknown>}} ProfileDownloadStore */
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
        let finished = false,
            started = false,
            cancelled = false;
        cancelToken?.promise?.then(() => {
            cancelled = true;
            if (started && !finished) this.#deps.ipcRenderer.send(IPC_CHANNELS.PROFILE_DOWNLOAD_CANCEL, id);
        });
        await this.#acquire();
        try {
            if (cancelled) throw new Error("Profile download cancelled");
            if (matches.length > 1) throw Object.assign(Error("Choose a profile"), { code: "CFW_PROFILE_AMBIGUOUS" });
            started = true;
            if (profilesPath !== this.#deps.store.state.app.profilesPath) throw Error("Profile directory changed");
            const response = responseRecord(
                await this.#deps.ipcRenderer.invoke(IPC_CHANNELS.PROFILE_DOWNLOAD, {
                    id,
                    url,
                    headersString,
                    home: clashPath,
                    ...(target === undefined ? {} : { time: target }),
                    language: this.#deps.getLanguage()
                })
            );
            const result = /** @type {ProfileDownloadResult} */ (responseRecord(response.result));
            if (!Array.isArray(response.mutations)) throw new Error("Invalid profile download response");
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
                    if (entry.type === "CHANGE_PROFILE") {
                        const current = app.profiles.files.find((file) => file.time === profile.time);
                        if (!current || current.url !== url || profile.url !== url) throw Error("Profile changed");
                        const saved = await this.#deps.store.dispatch("PATCH_PROFILE", {
                            time: profile.time,
                            ...(time === undefined ? {} : { expectedUrl: url }),
                            patch: {
                                ...(Object.hasOwn(profile, "subInfo") ? { subInfo: profile.subInfo } : {}),
                                ...(Object.hasOwn(profile, "homeWeb") ? { homeWeb: profile.homeWeb } : {})
                            }
                        });
                        if (saved === false) throw Error("Profile changed");
                    } else await this.#deps.store.dispatch("ACCEPT_DOWNLOADED_PROFILE", { profile });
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
                const targetIndex = files.findIndex((file) => file.time === targetTime && file.url === url);
                // Only a new import can lose to an already accepted URL.
                result.targetIndex =
                    targetIndex < 0 && target === undefined
                        ? files.findIndex((file) => !!url && file.url === url)
                        : targetIndex;
                result.targetTime = files[result.targetIndex]?.time;
                if (target !== undefined && targetIndex < 0) throw Error("Profile changed");
            }
            return result;
        } catch (error) {
            const detail = error && typeof error === "object" ? /** @type {{code?:unknown}} */ (error) : {};
            const code =
                typeof detail.code === "string" && /^CFW_[A-Z_]+$/.test(detail.code)
                    ? detail.code
                    : "CFW_PROFILE_DOWNLOAD_FAILED";
            const labels = createTranslator(this.#deps.getLanguage());
            return {
                success: false,
                cancelled,
                code,
                message:
                    code === "CFW_PROFILE_AMBIGUOUS"
                        ? String(labels.t("profileChooseExisting"))
                        : cancelled
                          ? String(labels.t("profileDownloadCancelled"))
                          : `${String(labels.t("profileDownloadFailed"))} (${code})`
            };
        } finally {
            finished = true;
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
