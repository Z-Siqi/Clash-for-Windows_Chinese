// @ts-check
"use strict";

/** @typedef {import("../../../shared/features/profiles/profiles-repository").ProfileEntry} ProfileEntry */
/** @typedef {import("../../../shared/features/profiles/profiles-repository").ProfileList} ProfileList */
/** @typedef {{success: boolean, message?: string | null, superseded?: boolean, rolledBack?: boolean, restoredProfileTime?: string, coreApplied?: boolean}} ProfileSwitchResult */
/** @typedef {{requestProfileSelection: (action: () => Promise<boolean | void>) => Promise<boolean | void>, refreshProfile: () => Promise<ProfileSwitchResult>, invalidateProfileRefresh?: () => void}} SelectionOperations */
/** @typedef {import("./profile-view-contracts").ProfileSelectionView} ProfileSelectionView */
/** @typedef {import("./profile-view-contracts").SelectionDependencies} SelectionDependencies */

// Shared Home operations are the reservation key, so cached views cannot admit
// two manual selections before Vue publishes its first busy/loading update.
class ProfileSelectionController {
    #feedback;
    /** @type {WeakMap<SelectionOperations, {index: number}>} */
    #clicks = new WeakMap();
    /** @type {WeakMap<SelectionOperations, object>} */
    #applying = new WeakMap();
    /** @type {WeakMap<ProfileSelectionView, object>} */
    #requests = new WeakMap();
    /** @param {SelectionDependencies} dependencies */
    constructor({ feedback }) {
        this.#feedback = feedback;
    }
    /** @param {SelectionOperations} operations */
    isClicked(operations) {
        return this.#clicks.has(operations);
    }
    /** @param {ProfileSelectionView} view @param {number} index */
    async select(view, index) {
        const owner = view.homeOperations;
        if (
            !Number.isInteger(index) ||
            !view.pfs.files?.[index] ||
            this.#clicks.has(owner) ||
            this.#applying.has(owner) ||
            view.homeState.proxyBusy
        )
            return false;
        const click = { index };
        this.#clicks.set(owner, click);
        try {
            return await owner.requestProfileSelection(async () => {
                view.loadingProfileIndex = [...view.loadingProfileIndex, index];
                try {
                    return await view.switchProfile(index);
                } finally {
                    view.loadingProfileIndex = view.loadingProfileIndex.filter((value) => value !== index);
                }
            });
        } finally {
            if (this.#clicks.get(owner) === click) this.#clicks.delete(owner);
        }
    }
    /** @param {ProfileSelectionView} view @param {number} index */
    async switch(view, index) {
        if (index === -1) return;
        const owner = view.homeOperations;
        const click = this.#clicks.get(owner);
        if (click && click.index !== index) return false;
        const previous = view.pfs.index;
        const profile = view.pfs.files?.[index];
        const request = {};
        this.#requests.set(view, request);
        this.#applying.set(owner, request);
        owner.invalidateProfileRefresh?.();
        let selected = false;
        const current = () =>
            this.#requests.get(view) === request &&
            (!selected || (view.pfs.index === index && view.pfs.files?.[index]?.time === profile?.time));
        const { labels, showDialog } = this.#feedback;
        try {
            await view.changeProfilesIndex({ index });
            selected = true;
            // Persistence can yield while another selection replaces this one.
            // Only the request still owning the saved card may apply to Core.
            if (!current()) return false;
            const { success, message, superseded, rolledBack, restoredProfileTime, coreApplied } =
                await owner.refreshProfile();
            if (superseded || !current()) return false;
            if (!success) {
                const response = await showDialog({
                    type: "error",
                    message: labels.couldNotSwitchProfile(),
                    detail: message || "",
                    buttons: labels.editInTextMode()
                });
                // A -> B -> A can occur while an older error dialog is open.
                if (!current()) return false;
                const restoredIndex = rolledBack
                    ? view.pfs.files.findIndex((file) => file.time === restoredProfileTime)
                    : coreApplied
                      ? index
                      : -1;
                await view.changeProfilesIndex({ index: restoredIndex });
                if (response.response === 1 && profile) view.openProfile(profile);
                return false;
            }
            if (index !== previous && (view.settings.connProfile ?? false)) {
                try {
                    await view.clashApi.closeConnections();
                } catch (_cleanupFailed) {
                    // Core already accepted this selection; optional connection
                    // cleanup cannot turn its persisted identity into no profile.
                    if (current()) this.#feedback.reportCleanupFailure?.();
                }
            }
            return current();
        } catch (error) {
            if (!current()) return false;
            if (selected) await view.changeProfilesIndex({ index: -1 });
            await showDialog({
                type: "error",
                message: labels.couldNotSwitchProfile(),
                detail: this.#errorText(error),
                buttons: [labels.ok()]
            });
            return false;
        } finally {
            if (this.#applying.get(owner) === request) this.#applying.delete(owner);
        }
    }
    /** @param {unknown} error */
    #errorText(error) {
        if (error && typeof error === "object" && "message" in error && error.message) return String(error.message);
        return String(error ?? "");
    }
}

module.exports = { ProfileSelectionController };
