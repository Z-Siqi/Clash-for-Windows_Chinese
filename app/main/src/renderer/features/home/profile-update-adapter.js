// @ts-check
"use strict";

const { HomeProfileUpdateController } = require("./profile-update-controller");

/** @typedef {import("./profile-update-controller").ScheduledProfiles} ScheduledProfiles */
/** @typedef {import("./profile-update-controller").ProfileUpdateDependencies} ProfileUpdateDependencies */
/**
 * @typedef {object} ProfileUpdateHome
 * @property {string} profilesPath
 * @property {boolean} isAppSuspend
 * @property {ScheduledProfiles | undefined} profiles
 * @property {{unavailable?: boolean} | undefined} profilesRecovery
 * @property {Record<string, number>} profileUpdateFailed
 * @property {string[]} failedProfileTimes
 * @property {() => Promise<unknown>} refreshProfile
 */
/**
 * @typedef {object} ProfileUpdateAdapterDependencies
 * @property {{modificationTimes: ProfileUpdateDependencies["files"]["times"]}} [profileFiles]
 * @property {(request: {url: string, time:string, headersString?: string}) => Promise<import("./profile-update-controller").ProfileDownloadResult>} downloadProfile
 * @property {ProfileUpdateDependencies["schedule"]} schedule
 * @property {(url: string) => void} reportFailure
 */

/** @param {ProfileUpdateHome} home @param {ProfileUpdateAdapterDependencies} dependencies */
function createHomeProfileUpdater(home, { profileFiles, downloadProfile, schedule, reportFailure }) {
    return new HomeProfileUpdateController({
        state: {
            read: () => ({
                folder: home.profilesPath,
                suspended: home.isAppSuspend,
                profiles: home.profiles,
                unavailable: !!home.profilesRecovery?.unavailable
            }),
            failedAt: (time) => home.profileUpdateFailed[time],
            clearFailure: (time) => {
                delete home.profileUpdateFailed[time];
            },
            succeeded: (time) => {
                delete home.profileUpdateFailed[time];
                home.failedProfileTimes = home.failedProfileTimes.filter((item) => item !== time);
            },
            failed: (time, at, url) => {
                reportFailure(url);
                if (!Object.prototype.hasOwnProperty.call(home.profileUpdateFailed, time))
                    home.profileUpdateFailed[time] = at;
                if (!home.failedProfileTimes.includes(time))
                    home.failedProfileTimes = [...home.failedProfileTimes, time];
            }
        },
        files: {
            times: async (folder) => (profileFiles ? profileFiles.modificationTimes(folder) : {})
        },
        actions: {
            download: (profile) =>
                downloadProfile({ time: profile.time, url: profile.url || "", headersString: profile.headers }),
            refresh: () => home.refreshProfile()
        },
        schedule,
        now: Date.now
    });
}

module.exports = { createHomeProfileUpdater };
