// @ts-check
"use strict";

/** @typedef {import("../../../shared/features/profiles/profiles-repository").ProfileList} ProfileList */
/** @typedef {import("../../../shared/features/profiles/profiles-repository").ProfileEntry} ProfileEntry */
/** @typedef {{profilesPath: string, profiles: ProfileList}} ProfilesState */
/** @typedef {{state: ProfilesState, commit: (name: string, payload: {profiles: ProfileList}) => void}} ProfileContext */
/** @typedef {{index?: number, profile?: ProfileEntry, profiles?: ProfileEntry[], time?: string, times?: string[], patch?: Record<string, unknown>}} ProfileMutation */
/** @typedef {{loadAsync: (folder: string) => Promise<ProfileList>, saveAsync: (folder: string, profiles: ProfileList) => Promise<void>, removeAsync: (folder: string, time: string) => Promise<ProfileList>}} ProfileRepository */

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
    /** @param {ProfileContext} context @param {string} name @param {ProfileMutation} [payload] */
    run(context, name, payload = {}) {
        const directory = context.state.profilesPath;
        const removedTime =
            name === "DELETE_PROFILE" && typeof payload.index === "number"
                ? context.state.profiles.files[payload.index]?.time
                : undefined;
        const task = this.queue.then(async () => {
            if (context.state.profilesPath !== directory) return false;
            const folder = context.state.profilesPath;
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
