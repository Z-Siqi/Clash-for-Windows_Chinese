// @ts-check
"use strict";

const { writeAtomicAsync } = require("../../../shared/core/storage/atomic-file");
const { readBoundedTextAsync } = require("../../core/storage/read-bounded-text");

/** @typedef {import("./profile-download-snapshot").SnapshotRequest} SnapshotRequest */
/** @typedef {import("../../../shared/features/profiles/profiles-repository").ProfilesRepository} ProfilesRepository */

// The worker computes the merge, while the repository queue owns the final
// identity check and writes. Removal and index saves use the same queue.
class ProfileDownloadCommit {
    /** @param {{fs:typeof import("node:fs"),path:typeof import("node:path"),profiles:ProfilesRepository}} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
    }
    /** @param {SnapshotRequest} request @param {string} folder @param {string} generatedTime @param {unknown} value @param {()=>boolean} current @param {()=>Promise<boolean>} [authorized] */
    async commit(request, folder, generatedTime, value, current, authorized = async () => true) {
        if (!value || typeof value !== "object") throw Error("Invalid profile result");
        const response =
            /** @type {{result?:{success?:boolean,message?:string,mergeConflict?:boolean},mutations?:unknown[],writes?:unknown[],checks?:unknown[]}} */ (
                value
            );
        if (!response.result?.success && !response.result?.mergeConflict)
            return { result: { success: false, message: response.result?.message }, mutations: [] };
        const { fs, path, profiles } = this.dependencies;
        const time = request.time || generatedTime;
        return profiles.exclusive(folder, async () => {
            const changed = () =>
                Object.assign(Error("Profile target changed"), { code: "CFW_PROFILE_TARGET_CHANGED" });
            if (!current() || !(await authorized())) throw changed();
            const list = profiles.parse(await profiles.read(folder));
            const index = list.files.findIndex((profile) => profile.time === time && profile.url === request.url);
            if (
                request.time
                    ? index < 0
                    : list.files.some((profile) => profile.url === request.url || profile.time === time)
            )
                throw changed();
            const conflict = response.result?.mergeConflict === true;
            const mutations = response.mutations;
            const mutation = mutations?.[0];
            if (!conflict && (mutations?.length !== 1 || !mutation || typeof mutation !== "object"))
                throw Error("Invalid profile result");
            const entry = /** @type {{type?:string,payload?:{profile?:{time?:string,url?:string}}}} */ (mutation);
            if (
                !conflict &&
                (entry.type !== (request.time ? "CHANGE_PROFILE" : "APPEND_PROFILE") ||
                    entry.payload?.profile?.time !== time ||
                    entry.payload.profile.url !== request.url)
            )
                throw Error("Invalid profile result");
            const target = path.join(folder, time);
            const allowed = new Set([
                target,
                target.replace(/\.ya?ml$/, ".base.yml"),
                target.replace(/\.ya?ml$/, ".change.yml")
            ]);
            const checks = request.time ? response.checks : [{ file: target, expected: null }];
            if (!Array.isArray(checks) || checks.length !== (request.time ? 3 : 1))
                throw Error("Invalid profile checks");
            const unchecked = new Set(request.time ? allowed : [target]);
            for (const item of checks) {
                if (!item || typeof item !== "object") throw Error("Invalid profile checks");
                const check = /** @type {{file?:unknown,expected?:unknown}} */ (item);
                if (
                    typeof check.file !== "string" ||
                    !unchecked.delete(check.file) ||
                    (check.expected !== null && typeof check.expected !== "string")
                )
                    throw Error("Invalid profile checks");
                await profiles.assertLocalTargetAsync(folder, path.basename(check.file));
                let actual = null;
                try {
                    actual = await readBoundedTextAsync({ fs, file: check.file });
                } catch (error) {
                    if (!error || typeof error !== "object" || !("code" in error) || error.code !== "ENOENT")
                        throw error;
                }
                if (actual !== check.expected) throw changed();
            }
            const writes = response.writes;
            if (!Array.isArray(writes) || !writes.length || writes.length > 3) throw Error("Invalid profile writes");
            if (!request.time && writes.length !== 1) throw Error("Invalid profile writes");
            const checked = writes.map((item) => {
                if (!item || typeof item !== "object") throw Error("Invalid profile writes");
                const write = /** @type {{file?:unknown,content?:unknown}} */ (item);
                if (typeof write.file !== "string" || typeof write.content !== "string" || !allowed.delete(write.file))
                    throw Error("Invalid profile writes");
                return { file: write.file, content: write.content };
            });
            if (conflict ? !request.time || !allowed.has(target) || checked.length !== 2 : allowed.has(target))
                throw Error("Invalid profile writes");
            for (const write of checked) {
                if (!current()) throw changed();
                await profiles.assertLocalTargetAsync(folder, path.basename(write.file));
                await writeAtomicAsync({ fs, path, file: write.file, content: write.content });
            }
            if (conflict) return { result: { success: false, message: response.result?.message }, mutations: [] };
            return { result: { success: true, targetIndex: request.time ? index : list.files.length }, mutations };
        });
    }
}
module.exports = { ProfileDownloadCommit };
