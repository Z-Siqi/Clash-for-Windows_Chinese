// @ts-check
"use strict";

/** @typedef {{code?:unknown, httpStatus?:unknown, cancelled?:unknown}} DownloadFailure */
/** @typedef {Pick<import("../i18n/language").TranslationClient,
 * "profileDownloadCancelled" | "profileDownloadFailed" | "selectedProfileMissing" | "profileChooseExisting" |
 * "profileProcessingTimedOut" | "localFileAlreadyExist" | "diffChangeContainConflict" | "failMergeProfile" |
 * "downloadProfile" | "failedErrorHTTP" | "profileMetadataUnconfirmed" | "profileDownloadUnconfirmed">} DownloadLabels */

// A subscription URL may itself be a credential. Rebuild messages from a
// closed set of causes at each process boundary, never from transport text.
/** @param {DownloadLabels} labels @param {DownloadFailure} [failure] */
function downloadFailure(labels, failure) {
    const { code, httpStatus, cancelled } = failure ?? {};
    if (cancelled === true) return { success: false, cancelled: true, message: labels.profileDownloadCancelled() };
    switch (code) {
        case "CFW_PROFILE_METADATA_UNCONFIRMED":
            return { success: false, code, message: labels.profileMetadataUnconfirmed() };
        case "CFW_PROFILE_DOWNLOAD_UNCONFIRMED":
            return { success: false, code, message: labels.profileDownloadUnconfirmed() };
        case "CFW_PROFILE_HTTP":
            if (
                typeof httpStatus === "number" &&
                Number.isInteger(httpStatus) &&
                httpStatus >= 100 &&
                httpStatus <= 599 &&
                httpStatus !== 200
            )
                return {
                    success: false,
                    code,
                    httpStatus,
                    message: `${labels.downloadProfile()} ${labels.failedErrorHTTP()} (${httpStatus})`
                };
            break;
        case "CFW_PROFILE_AMBIGUOUS":
            return { success: false, code, message: labels.profileChooseExisting() };
        case "CFW_PROFILE_TARGET_CHANGED":
            return { success: false, code, message: labels.selectedProfileMissing() };
        case "CFW_PROFILE_EXISTS":
            return { success: false, code, message: labels.localFileAlreadyExist() };
        case "CFW_PROFILE_MERGE_CONFLICT":
            return { success: false, code, message: labels.failMergeProfile() };
        case "CFW_PROFILE_UNRESOLVED_CONFLICT":
            return { success: false, code, message: labels.diffChangeContainConflict() };
        case "CFW_PROFILE_TIMEOUT":
            return { success: false, code, message: labels.profileProcessingTimedOut() };
    }
    const reason =
        typeof code === "string" &&
        /^CFW_PROFILES_(?:INVALID|DIRECTORY|UNKNOWN|(?:READ|WRITE)_(?:PERMISSION|IO|MISSING|UNSAFE))$/.test(code)
            ? code
            : "CFW_PROFILE_DOWNLOAD_FAILED";
    return { success: false, code: reason, message: `${labels.profileDownloadFailed()} (${reason})` };
}

module.exports = { downloadFailure };
