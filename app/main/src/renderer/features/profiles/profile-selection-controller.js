// @ts-check
"use strict";

/** @typedef {import("../../../shared/core/network/profile-refresh-state").ProfileCandidate} Candidate */
/** @typedef {{success: boolean, message?: string | null, superseded?: boolean, deferred?:boolean, coreApplied?: boolean, coreState?:string}} ProfileSwitchResult */
/** @typedef {{requestProfileSelection: (action: () => Promise<boolean | void>) => Promise<boolean | void>, refreshProfile: (options: {candidate: Candidate}) => Promise<ProfileSwitchResult>}} SelectionOperations */
/** @typedef {import("./profile-view-contracts").ProfileSelectionView} ProfileSelectionView */
/** @typedef {import("./profile-view-contracts").SelectionDependencies} SelectionDependencies */

// Shared Home operations are the reservation key, so cached views cannot admit
// two manual selections before Vue publishes its first busy/loading update.
class ProfileSelectionController {
    #feedback;
    /** @type {WeakMap<SelectionOperations, Candidate>} */
    #clicks = new WeakMap();
    /** @type {WeakMap<SelectionOperations, object>} */
    #applying = new WeakMap();
    /** @param {SelectionDependencies} dependencies */
    constructor({ feedback }) {
        this.#feedback = feedback;
    }
    /** @param {SelectionOperations} operations */
    isClicked(operations) {
        return this.#clicks.has(operations);
    }
    /** @param {ProfileSelectionView} view @param {number} index */
    async select(view, index, saveOnly = false) {
        const owner = view.homeOperations;
        if (
            !Number.isInteger(index) ||
            !view.pfs.files?.[index] ||
            this.#clicks.has(owner) ||
            this.#applying.has(owner) ||
            view.homeState.proxyBusy
        )
            return false;
        const { time, url, headers } = view.pfs.files[index];
        const click = { time, url, directory: view.profilesPath };
        this.#clicks.set(owner, click);
        try {
            return await owner.requestProfileSelection(async () => {
                if (view.profilesPath !== click.directory) return false;
                index = view.pfs.files.findIndex(
                    (entry) => entry.time === time && entry.url === url && (entry.headers ?? "") === (headers ?? "")
                );
                if (index < 0) return false;
                view.loadingProfileIndex = [...view.loadingProfileIndex, index];
                try {
                    if (saveOnly) {
                        const status = view.homeState.profileActivation;
                        if (status?.phase !== "unsaved" || status.runningTime !== time) return false;
                        const result = await owner.refreshProfile({ candidate: { ...click, saveOnly: true } });
                        return result.success && !result.superseded;
                    }
                    return await view.switchProfile(index);
                } finally {
                    view.loadingProfileIndex = view.loadingProfileIndex.filter((value) => value !== index);
                }
            });
        } finally {
            if (this.#clicks.get(owner) === click) this.#clicks.delete(owner);
        }
    }
    /** @param {ProfileSelectionView} view @param {number} index @param {Candidate["matchesDownload"]} [matchesDownload] */
    async switch(view, index, refreshOnly = false, matchesDownload = undefined) {
        if (index === -1) return;
        const owner = view.homeOperations;
        const profile = view.pfs.files?.[index];
        if (!profile) return false;
        const { time, url, headers } = profile;
        const directory = view.profilesPath;
        const click = this.#clicks.get(owner);
        if (click && (click.time !== time || click.url !== url || click.directory !== directory)) return false;
        const manual = !!click && !refreshOnly && !matchesDownload;
        const before = manual ? view.homeState.profileActivation : undefined;
        const previous = manual ? before?.runningTime : view.pfs.files[view.pfs.index]?.time;
        const api = manual ? view.clashApi : undefined;
        const candidate = {
            time,
            url,
            directory,
            ...(refreshOnly ? { refreshOnly: true } : {}),
            ...(matchesDownload ? { matchesDownload } : {})
        };
        this.#applying.set(owner, candidate);
        const find = () =>
            view.pfs.files.find(
                (entry) => entry.time === time && entry.url === url && (entry.headers ?? "") === (headers ?? "")
            );
        const current = () => this.#applying.get(owner) === candidate && view.profilesPath === directory && !!find();
        const { labels, showDialog } = this.#feedback;
        try {
            /** @type {ProfileSwitchResult} */
            let result;
            try {
                result = await owner.refreshProfile({ candidate });
            } catch {
                result = { success: false, coreState: "unknown", message: labels.profileCoreUnknown() };
            }
            if (result.superseded || result.deferred || !current()) return false;
            // A manual choice can be running even if its startup write failed.
            // Never send a disconnect to a replacement controller or for a
            // rejected, partial or otherwise unverified manual change.
            const after = manual ? view.homeState.profileActivation : undefined;
            const switched = manual
                ? previous &&
                  before?.directory === directory &&
                  after?.directory === directory &&
                  before.coreRevision === after.coreRevision &&
                  api === view.clashApi &&
                  after.runningTime === time &&
                  ((result.success && after.phase === "applied") ||
                      (result.coreApplied &&
                          result.coreState === "accepted" &&
                          (after.phase === "unsaved" || after.phase === "unconfirmed")))
                : result.success;
            if (!refreshOnly && switched && time !== previous && view.settings.connProfile) {
                try {
                    await (api || view.clashApi).closeConnections();
                } catch (_cleanupFailed) {
                    // Optional cleanup cannot undo the accepted profile.
                    if (current()) this.#feedback.reportCleanupFailure?.();
                }
                if (!current()) return false;
            }
            if (!result.success) {
                const editable =
                    result.coreState !== "unknown" && result.coreState !== "accepted" && !result.coreApplied;
                const response = await showDialog({
                    type: "error",
                    message: labels.couldNotSwitchProfile(),
                    detail: result.message || "",
                    buttons: editable ? labels.editInTextMode() : [labels.ok()]
                });
                // Closing a dialog cannot change the applied or saved selection.
                const target = current() && find();
                if (editable && response.response === 1 && target) await view.openProfile(target);
                return false;
            }
            return current();
        } catch {
            // A dismissed or unavailable dialog cannot change the apply result.
            return false;
        } finally {
            if (this.#applying.get(owner) === candidate) this.#applying.delete(owner);
        }
    }
}

module.exports = { ProfileSelectionController };
