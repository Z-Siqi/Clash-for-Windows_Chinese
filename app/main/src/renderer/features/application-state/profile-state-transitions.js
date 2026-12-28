// @ts-check
"use strict";

/** @typedef {import("../../../shared/features/profiles/profiles-repository").ProfileList} ProfileList */
/** @typedef {import("../../../shared/features/profiles/profiles-repository").ProfileEntry} ProfileEntry */
/** @typedef {{profiles: ProfileList}} ProfileState */

// This owner constructs the next in-memory list. Queued actions persist that
// draft before publishing it to Vue.
class ProfileStateTransitions {
    /** @param {ProfileState} state @param {{profiles: ProfileList}} payload */
    load(state, { profiles }) {
        state.profiles = profiles;
    }
    save() {
        // SAVE_PROFILES asks the persistence owner to save unchanged state.
    }
    /** @param {ProfileState} state @param {{profiles: ProfileEntry[]}} payload */
    replaceFiles(state, { profiles }) {
        state.profiles = { ...state.profiles, files: profiles };
    }
    /** @param {ProfileState} state @param {{times?: string[]}} payload */
    reorder(state, { times = [] }) {
        const current = state.profiles;
        const selected = current.files[current.index]?.time;
        const remaining = new Map(current.files.map((profile) => [profile.time, profile]));
        const files = [];
        for (const time of times) {
            const profile = remaining.get(time);
            if (!profile) continue;
            files.push(profile);
            remaining.delete(time);
        }
        files.push(...remaining.values());
        state.profiles = {
            ...current,
            files,
            index: selected === undefined ? -1 : files.findIndex((profile) => profile.time === selected)
        };
    }
    /** @param {ProfileState} state @param {{index: number}} payload */
    select(state, { index }) {
        state.profiles = { ...state.profiles, index };
    }
    /** @param {ProfileState} state @param {{index: number, profile?: ProfileEntry}} payload */
    replace(state, { index, profile }) {
        if (!profile) return;
        const files = state.profiles.files.slice();
        files[index] = profile;
        state.profiles = { ...state.profiles, files };
    }
    /** @param {ProfileState} state @param {{time?: string, patch?: Record<string, unknown>,expectedUrl?: string,matchesSource?:()=>boolean}} payload */
    patch(state, { time, patch, expectedUrl, matchesSource }) {
        if (!time || !patch || matchesSource?.() === false) return;
        const index = state.profiles.files.findIndex((profile) => profile.time === time);
        if (index < 0 || (expectedUrl !== undefined && state.profiles.files[index].url !== expectedUrl)) return;
        const files = state.profiles.files.slice();
        // A dialog changes only its editable fields. Preserve metadata accepted
        // while it was open, and keep the repository's immutable file identity.
        files[index] = { ...files[index], ...patch, time };
        state.profiles = { ...state.profiles, files };
    }
    /** @param {ProfileState} state @param {{index: number}} payload */
    remove(state, { index }) {
        const files = state.profiles.files.slice();
        files.splice(index, 1);
        const selected = state.profiles.index;
        state.profiles = {
            ...state.profiles,
            files,
            index: selected === index ? -1 : selected > index ? selected - 1 : selected
        };
    }
    /** @param {ProfileState} state @param {{profile?: ProfileEntry}} payload */
    append(state, { profile }) {
        if (profile) state.profiles = { ...state.profiles, files: [...(state.profiles.files || []), profile] };
    }
    /** @param {ProfileState} state @param {{profile?: ProfileEntry}} payload */
    acceptDownload(state, { profile }) {
        if (!profile) return;
        const current = state.profiles;
        const index = current.files.findIndex(
            (item) =>
                item.time === profile.time ||
                (typeof profile.url === "string" && profile.url.length > 0 && item.url === profile.url)
        );
        if (index < 0) {
            this.append(state, { profile });
            return;
        }
        // A concurrent download may have written a different file. Its metadata
        // belongs to that file, so keep the first accepted download intact.
        if (current.files[index].time !== profile.time) return;
        const files = current.files.slice();
        files[index] = {
            ...files[index],
            ...(Object.hasOwn(profile, "subInfo") ? { subInfo: profile.subInfo } : {}),
            ...(Object.hasOwn(profile, "homeWeb") ? { homeWeb: profile.homeWeb } : {})
        };
        state.profiles = { ...current, files };
    }
    bindings() {
        return {
            LOAD_PROFILES: this.load.bind(this),
            SAVE_PROFILES: this.save.bind(this),
            CHANGE_PROFILES: this.replaceFiles.bind(this),
            REORDER_PROFILES: this.reorder.bind(this),
            CHANGE_PROFILES_INDEX: this.select.bind(this),
            CHANGE_PROFILE: this.replace.bind(this),
            PATCH_PROFILE: this.patch.bind(this),
            DELETE_PROFILE: this.remove.bind(this),
            ACCEPT_DOWNLOADED_PROFILE: this.acceptDownload.bind(this),
            APPEND_PROFILE: this.append.bind(this)
        };
    }
}

module.exports = { ProfileStateTransitions };
