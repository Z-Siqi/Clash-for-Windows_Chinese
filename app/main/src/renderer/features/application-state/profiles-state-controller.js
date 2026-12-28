// @ts-check
"use strict";

/** @typedef {import("../../../shared/features/profiles/profiles-repository").ProfileList} ProfileList */
/** @typedef {import("../../../shared/features/profiles/profiles-repository").ProfileEntry} ProfileEntry */
/** @typedef {{profilesPath: string, profiles: ProfileList, profileSelectionUnconfirmed?:boolean}} ProfilesState */
/** @typedef {{state: ProfilesState, commit: (name: string, payload: {profiles: ProfileList}|boolean) => void}} ProfileContext */
/** @typedef {{index?: number, profile?: ProfileEntry, profiles?: ProfileEntry[], time?: string, times?: string[], patch?: Record<string, unknown>, current?:()=>boolean,sourceDigest?:string,verifySource?:()=>Promise<false|string>,matchesSource?:()=>boolean,onPublished?:(file:ProfileEntry)=>void}} ProfileMutation */
/** @typedef {import("../../../shared/features/profiles/profiles-repository").PreviousSelection} PreviousSelection */
/** @typedef {{loadAsync: (folder: string) => Promise<ProfileList>, saveAsync: (folder: string, profiles: ProfileList, previous?:PreviousSelection) => Promise<void>, removeAsync: (folder: string, time: string) => Promise<ProfileList>}} ProfileRepository */

// Serialize against the latest state. One publishing mutation follows the
// durable write; a rejection leaves the next queued action usable.
class ProfilesStateController {
    /** @param {{repository: ProfileRepository, reduce: (name: string, state: ProfilesState, payload: ProfileMutation) => void}} dependencies */
    constructor({ repository, reduce }) {
        this.repository = repository;
        this.reduce = reduce;
        /** @type {Promise<unknown>} */
        this.queue = Promise.resolve();
    }
    /** @param {ProfileContext} context @param {string} folder @param {ProfileMutation} payload @param {ProfileList} [changed] */
    async #saveChecked(context, folder, payload, changed) {
        const previous = context.state.profiles;
        const index = previous.files.findIndex((profile) => profile.time === payload.time);
        const download = !!payload.matchesSource;
        const append = download && !!payload.profile;
        if ((append ? index >= 0 : index < 0) || (changed && !download && index !== previous.index)) return false;
        const sameList = () => context.state.profilesPath === folder && context.state.profiles === previous;
        const pending = () => sameList() && payload.current?.() !== false;
        // A lost selection reply and failed read leave the old list in memory.
        // This fact belongs to that list, independently of later Core requests.
        const uncertain = () => {
            if (!changed && sameList()) context.commit("SET_PROFILE_SELECTION_UNCONFIRMED", true);
            return Object.assign(Error("The saved profile could not be confirmed"), {
                code: "CFW_PROFILE_SELECTION_UNKNOWN"
            });
        };
        const read = () =>
            this.repository.loadAsync(folder).catch(() => {
                throw uncertain();
            });
        const before = await read();
        if (!pending()) return false;
        const sourceDigest = payload.verifySource ? await payload.verifySource() : payload.sourceDigest;
        if (sourceDigest === false || !pending()) return false;
        // The page may have stayed open while another editor replaced list.yml.
        // Do not rewrite unrelated metadata or a recovery index we have never read.
        const original = JSON.stringify(previous);
        if (JSON.stringify(before) !== original) throw uncertain();
        if (context.state.profileSelectionUnconfirmed) context.commit("SET_PROFILE_SELECTION_UNCONFIRMED", false);
        const next = changed || { ...previous, index };
        const unchanged = JSON.stringify(next) === original;
        if (unchanged && !download) return true;
        let acknowledged = false;
        try {
            await this.repository.saveAsync(folder, next, {
                index: previous.index,
                sourceDigest,
                ...(changed && !append ? { entry: previous.files[index] } : {}),
                ...(download ? { downloadTime: payload.time } : {})
            });
            acknowledged = true;
        } catch {
            // A lost acknowledgement can occur after the atomic replacement.
            // The normal read-only load path distinguishes it from a failed write.
        }
        if (!sameList()) return false;
        const saved = await read();
        if (!sameList()) return false;
        const observed = JSON.stringify(saved);
        if (observed === original) {
            if (unchanged) return acknowledged && pending();
            // A checked preference can be refused because the source was
            // replaced between renderer verification and the host write.
            if (payload.verifySource && pending() && !(await payload.verifySource())) return false;
            throw Object.assign(Error("The previous selection is still saved"), {
                code: "CFW_PROFILE_SELECTION_UNSAVED"
            });
        }
        if (observed !== JSON.stringify(next)) throw uncertain();
        // An in-flight write still owns its disk result. Let newer queued actions
        // start from that confirmed state, even if its initiating view has retired.
        context.commit("PUBLISH_PROFILES", { profiles: saved });
        if (download && !append) payload.onPublished?.(saved.files[index]);
        // The former usage and homepage deliberately no longer match after publication.
        return (
            context.state.profilesPath === folder &&
            (download ? payload.matchesSource?.() : payload.current?.()) !== false
        );
    }
    /** @param {ProfileContext} context @param {string} name @param {ProfileMutation} [payload] */
    run(context, name, payload = {}) {
        const directory = context.state.profilesPath;
        const removedTime =
            name === "DELETE_PROFILE" && typeof payload.index === "number"
                ? context.state.profiles.files[payload.index]?.time
                : undefined;
        const task = this.queue.then(async () => {
            if (context.state.profilesPath !== directory || payload.current?.() === false) return false;
            const folder = context.state.profilesPath;
            if (context.state.profileSelectionUnconfirmed && name !== "LOAD_PROFILES" && name !== "DELETE_PROFILE") {
                // All other edits derive a full list from memory. Reconcile
                // only the lost index, never adopt unrelated external edits.
                const prior = context.state.profiles;
                const saved = await this.repository.loadAsync(folder).catch(() => null);
                if (
                    context.state.profilesPath !== folder ||
                    context.state.profiles !== prior ||
                    payload.current?.() === false
                )
                    return false;
                if (!saved || JSON.stringify(saved) !== JSON.stringify({ ...prior, index: saved.index }))
                    throw Object.assign(Error("The saved profile could not be confirmed"), {
                        code: "CFW_PROFILE_SELECTION_UNKNOWN"
                    });
                context.commit("PUBLISH_PROFILES", { profiles: { ...prior, index: saved.index } });
            }
            if (name === "CHANGE_PROFILES_INDEX" && typeof payload.time === "string")
                return this.#saveChecked(context, folder, payload);
            let profiles;
            if (name === "LOAD_PROFILES") profiles = await this.repository.loadAsync(folder);
            else if (name === "DELETE_PROFILE") {
                if (!removedTime)
                    throw Object.assign(Error("Profile no longer exists"), {
                        code: "CFW_PROFILES_UNKNOWN"
                    });
                profiles = await this.repository.removeAsync(folder, removedTime);
            } else {
                const next = { ...context.state };
                if (name !== "SAVE_PROFILES") this.reduce(name, next, payload);
                if (
                    (name === "PATCH_PROFILE" || name === "ACCEPT_DOWNLOADED_PROFILE") &&
                    next.profiles === context.state.profiles
                )
                    return false;
                profiles = next.profiles;
                if ((name === "PATCH_PROFILE" || name === "ACCEPT_DOWNLOADED_PROFILE") && payload.current)
                    return this.#saveChecked(context, folder, payload, profiles);
                await this.repository.saveAsync(folder, profiles);
            }
            if (context.state.profilesPath !== folder) return false;
            context.commit("PUBLISH_PROFILES", { profiles });
            return true;
        });
        this.queue = task.catch(() => {
            /* Failed persistence must not poison later attempts. */
        });
        return task;
    }
}
module.exports = { ProfilesStateController };
