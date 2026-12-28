// @ts-check
"use strict";
const { profileRefreshTarget } = require("../../../shared/core/network/profile-refresh-state");

/** @typedef {{url?: string, time: string, interval?: number, cron?: string, headers?: string}} ScheduledProfile */
/** @typedef {{index: number, files?: ScheduledProfile[], recovery?: {requiresReview?: boolean}}} ScheduledProfiles */
/** @typedef {import("../../../shared/core/network/profile-refresh-state").ProfileActivation} ProfileActivation */
/** @typedef {import("../../../shared/core/network/profile-refresh-state").ProfileCandidate} Candidate */
/** @typedef {{folder: string, suspended: boolean, profiles?: ScheduledProfiles, unavailable: boolean, api?:object, coreRevision?:number, applyRevision?:number, activation?:ProfileActivation|null}} ProfileUpdateSnapshot */
/** @typedef {{success?: boolean, message?: string, targetIndex?: number, targetTime?:string, code?:string, httpStatus?:number, cancelled?:boolean,matchesDownload?: Candidate["matchesDownload"]}} ProfileDownloadResult */
/** @typedef {Pick<ProfileDownloadResult,"code"|"httpStatus">} FailureCause */
/** @typedef {number | string | Date} ProfileTimestamp */
/**
 * @typedef {object} ProfileUpdateDependencies
 * @property {{read: () => ProfileUpdateSnapshot, failedAt: (time: string) => number | undefined, clearFailure: (time: string) => void, succeeded: (time: string) => void, failed: (time: string, at: number, cause?:FailureCause) => void, incomplete:(unknown:boolean)=>void}} state
 * @property {{times: (folder: string) => Promise<Record<string, ProfileTimestamp>>}} files
 * @property {{download: (profile: ScheduledProfile) => Promise<ProfileDownloadResult>, refresh: (candidate:Candidate) => Promise<unknown>,checkDownload?:(failure:ProfileDownloadResult)=>Promise<void>|undefined}} actions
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
        const { folder, coreRevision, api } = initial;
        // Local profiles and cron-only subscriptions never consume modification times.
        const needsTimes = initial.profiles.files?.some(
            (profile) => profile.url && profile.interval && profile.interval > 0
        );
        const times = needsTimes ? await files.times(folder) : {};
        if (!this.current(folder)) return;
        const updating = this.updating.get(folder) || new Set();
        this.updating.set(folder, updating);
        const profiles = (state.read().profiles?.files || [])
            .filter((profile) => Boolean(profile.url) && !updating.has(profile.time) && this.due(profile, times, now()))
            .map(({ time, url, headers }) => ({ time, url, headers }));
        for (const profile of profiles) updating.add(profile.time);
        try {
            const results = await Promise.allSettled(profiles.map(async (profile) => actions.download(profile)));
            if (!this.current(folder)) return;
            const identities = () => new Map(state.read().profiles?.files?.map((file) => [file.time, file]));
            let currentFiles = identities();
            for (let index = 0; index < results.length; index++) {
                const result = results[index];
                const { time, url, headers } = profiles[index];
                if (!url) continue;
                const matches = () => {
                    const file = currentFiles.get(time);
                    return file?.url === url && (file.headers ?? "") === (headers ?? "");
                };
                if (!matches()) continue;
                if (result.status === "rejected") {
                    state.failed(time, now());
                    continue;
                }
                if (result.value.cancelled === true) continue;
                if (result.value.targetTime !== undefined && result.value.targetTime !== time) continue;
                const snapshot = state.read();
                const target = profileRefreshTarget(snapshot.activation, folder, coreRevision);
                if (
                    result.value.success &&
                    target &&
                    target.time === time &&
                    snapshot.api === api &&
                    snapshot.coreRevision === coreRevision
                ) {
                    const { refreshOnly } = target;
                    let revision = snapshot.applyRevision;
                    let outcome,
                        unknown = false;
                    try {
                        const request = actions.refresh({
                            time,
                            url,
                            directory: folder,
                            ...(result.value.matchesDownload ? { matchesDownload: result.value.matchesDownload } : {}),
                            ...(refreshOnly ? { refreshOnly: true } : {})
                        });
                        revision = state.read().applyRevision;
                        outcome = await request;
                    } catch {
                        unknown = true;
                    }
                    // An awaited refresh can allow a reorder or removal.
                    if (!this.current(folder)) return;
                    currentFiles = identities();
                    if (!matches()) continue;
                    const latest = state.read();
                    const complete =
                        outcome &&
                        typeof outcome === "object" &&
                        (("success" in outcome && outcome.success === true) ||
                            ("differentDownload" in outcome && outcome.differentDownload) ||
                            ("superseded" in outcome && outcome.superseded) ||
                            ("cancelled" in outcome && outcome.cancelled));
                    if (
                        !complete &&
                        latest.api === api &&
                        latest.coreRevision === coreRevision &&
                        revision === latest.applyRevision
                    )
                        state.incomplete(unknown);
                }
                if (!this.current(folder)) return;
                if (result.value.success) state.succeeded(time);
                else if (result.value.message || result.value.code) {
                    if (result.value.targetTime && snapshot.coreRevision === coreRevision && snapshot.api === api) {
                        await actions.checkDownload?.(result.value);
                        if (!this.current(folder)) return;
                        currentFiles = identities();
                        if (!matches()) continue;
                    }
                    const { code, httpStatus } = result.value;
                    state.failed(time, now(), { code, httpStatus });
                }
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
