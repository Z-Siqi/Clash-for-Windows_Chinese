// @ts-check
"use strict";

/** @typedef {{url?: string, time: string, interval?: number, cron?: string, headers?: string}} ScheduledProfile */
/** @typedef {{index: number, files?: ScheduledProfile[], recovery?: {requiresReview?: boolean}}} ScheduledProfiles */
/** @typedef {{folder: string, suspended: boolean, profiles?: ScheduledProfiles, unavailable: boolean}} ProfileUpdateSnapshot */
/** @typedef {{success?: boolean, message?: string, targetIndex?: number}} ProfileDownloadResult */
/** @typedef {number | string | Date} ProfileTimestamp */
/**
 * @typedef {object} ProfileUpdateDependencies
 * @property {{read: () => ProfileUpdateSnapshot, failedAt: (time: string) => number | undefined, clearFailure: (time: string) => void, succeeded: (time: string) => void, failed: (time: string, at: number,url:string) => void}} state
 * @property {{times: (folder: string) => Promise<Record<string, ProfileTimestamp>>}} files
 * @property {{download: (profile: ScheduledProfile) => Promise<ProfileDownloadResult>, refresh: () => Promise<unknown>}} actions
 * @property {{matchesCron: (expression: string, now: number) => boolean, expired: (at: ProfileTimestamp, hours: number, now: number) => boolean}} schedule
 * @property {() => number} now
 */

// Background subscriptions continue while Home is hidden. One owner retains
// in-flight profile IDs across ticks, even when several entries use one URL.
class HomeProfileUpdateController {
    /** @param {ProfileUpdateDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
        /** @type {Map<string, Set<string>>} */
        this.updating = new Map();
        this.closed = false;
    }
    /** @param {string} folder */
    current(folder) {
        const state = this.dependencies.state.read();
        return !this.closed && state.folder === folder && !state.suspended;
    }
    /** @param {ScheduledProfile} profile @param {Record<string, ProfileTimestamp>} times @param {number} now */
    due(profile, times, now) {
        const { state, schedule } = this.dependencies;
        try {
            if (profile.cron && schedule.matchesCron(profile.cron, now)) return true;
            if (!profile.url || !profile.interval || profile.interval <= 0 || !times[profile.time]) return false;
            const failedAt = state.failedAt(profile.time);
            if (failedAt !== undefined) {
                if (!schedule.expired(failedAt, profile.interval, now)) return false;
                state.clearFailure(profile.time);
            }
            return schedule.expired(times[profile.time], profile.interval, now);
        } catch (_error) {
            // Invalid cron expressions and unreadable timestamps cannot authorize an update.
            return false;
        }
    }
    async update() {
        const { state, files, actions, now } = this.dependencies;
        const initial = state.read();
        if (this.closed || !initial.profiles || initial.suspended) return;
        const folder = initial.folder;
        // Local profiles and cron-only subscriptions never consume modification times.
        const needsTimes = initial.profiles.files?.some(
            (profile) => profile.url && profile.interval && profile.interval > 0
        );
        const times = needsTimes ? await files.times(folder) : {};
        if (!this.current(folder)) return;
        const updating = this.updating.get(folder) || new Set();
        this.updating.set(folder, updating);
        const profiles = (state.read().profiles?.files || []).filter(
            (profile) => Boolean(profile.url) && !updating.has(profile.time) && this.due(profile, times, now())
        );
        for (const profile of profiles) updating.add(profile.time);
        try {
            const results = await Promise.allSettled(profiles.map((profile) => actions.download(profile)));
            if (!this.current(folder)) return;
            let selected = state.read().profiles;
            const identities = () => new Map(selected?.files?.map((file) => [file.time, file.url]));
            let currentUrls = identities();
            for (let index = 0; index < results.length; index++) {
                const result = results[index];
                const { time, url } = profiles[index];
                if (!url) continue;
                if (currentUrls.get(time) !== url) continue;
                if (result.status === "rejected") {
                    state.failed(time, now(), url);
                    continue;
                }
                if (result.value.success && selected?.files?.[selected.index]?.time === time) {
                    await actions.refresh();
                    // An awaited refresh can allow a reorder or removal.
                    selected = state.read().profiles;
                    currentUrls = identities();
                    if (currentUrls.get(time) !== url) continue;
                }
                if (!this.current(folder)) return;
                if (result.value.success) state.succeeded(time);
                else if (result.value.message) state.failed(time, now(), url);
            }
        } finally {
            for (const profile of profiles) updating.delete(profile.time);
            if (!updating.size) this.updating.delete(folder);
        }
    }
    dispose() {
        this.closed = true;
    }
}

module.exports = { HomeProfileUpdateController };
