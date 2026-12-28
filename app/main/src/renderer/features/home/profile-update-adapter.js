// @ts-check
"use strict";

const { HomeProfileUpdateController } = require("./profile-update-controller");

/** @typedef {import("./profile-update-controller").ScheduledProfiles} ScheduledProfiles */
/** @typedef {import("./profile-update-controller").ProfileUpdateDependencies} ProfileUpdateDependencies */
/**
 * @typedef {object} ProfileUpdateHome
 * @property {string} profilesPath
 * @property {ProfileUpdateDependencies["actions"]["checkDownload"]} [checkDownload]
 * @property {boolean} isAppSuspend
 * @property {ScheduledProfiles | undefined} profiles
 * @property {{unavailable?: boolean} | undefined} profilesRecovery
 * @property {Record<string, number>} profileUpdateFailed
 * @property {string[]} failedProfileTimes
 * @property {number} [coreRunRevision]
 * @property {number} [profileApplyRevision]
 * @property {object} [clashApi]
 * @property {import("./profile-update-controller").ProfileActivation|null} [profileActivation]
 * @property {(options:{candidate:import("./profile-update-controller").Candidate}) => Promise<unknown>} refreshProfile
 */
/**
 * @typedef {object} ProfileUpdateAdapterDependencies
 * @property {{modificationTimes: ProfileUpdateDependencies["files"]["times"]}} [profileFiles]
 * @property {(request: {url: string, time:string, headersString?: string}) => Promise<import("./profile-update-controller").ProfileDownloadResult>} downloadProfile
 * @property {ProfileUpdateDependencies["schedule"]} schedule
 * @property {(cause?: import("./profile-update-controller").FailureCause) => void} reportFailure
 * @property {() => {profileDownloadIncomplete:()=>string}} getLanguage
 */

/** @param {ProfileUpdateHome} home @param {ProfileUpdateAdapterDependencies} dependencies */
function createHomeProfileUpdater(home, { profileFiles, downloadProfile, schedule, reportFailure, getLanguage }) {
    return new HomeProfileUpdateController({
        state: {
            read: () => ({
                folder: home.profilesPath,
                api: home.clashApi,
                coreRevision: home.coreRunRevision,
                applyRevision: home.profileApplyRevision,
                activation: home.profileActivation,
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
            incomplete: (unknown) => {
                const prior = home.profileActivation;
                const message = getLanguage().profileDownloadIncomplete();
                if (unknown || !prior)
                    home.profileActivation = {
                        phase: "unknown",
                        directory: home.profilesPath,
                        coreRevision: home.coreRunRevision,
                        message
                    };
                else if (!prior.message) home.profileActivation = { ...prior, message };
            },
            failed: (time, at, cause) => {
                reportFailure(cause);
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
            checkDownload: (failure) => home.checkDownload?.(failure),
            download: (profile) =>
                downloadProfile({ time: profile.time, url: profile.url || "", headersString: profile.headers }),
            refresh: (candidate) => home.refreshProfile({ candidate })
        },
        schedule,
        now: Date.now
    });
}

module.exports = { createHomeProfileUpdater };
