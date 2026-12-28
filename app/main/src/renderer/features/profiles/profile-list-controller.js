// @ts-check
"use strict";

/** @typedef {import("../../../shared/core/ipc/contracts").ProfileList} ProfileList */
/** @typedef {import("./profile-selection-controller").SelectionOperations} SelectionOperations */
/** @typedef {{key: string, name: string, value?: string | number, required?: boolean, placeholder?: string, validate?: (value: string) => string}} MetadataField */
/** @typedef {{name: () => string, headers: () => string, updateInterval: () => string, updateIntervalMustBeInteger: () => string, updateCron: () => string, editProfileInformation: () => string, askDelete: () => string, no: () => string, yes: () => string, profileUpdateFail: () => string, profileStartupUnknown: () => string, ok: () => string}} ListLabels */
/** @typedef {import("./profile-view-contracts").ProfileListView} ProfileListView */
/** @typedef {{feedback: {labels: () => ListLabels, dialog: (options: {type: "warning", message: string, buttons: string[]}) => Promise<{response: number}>}, guard: {selectionPending: (operations: SelectionOperations) => boolean}}} ListDependencies */

// Dialogs hold a filename, never a mutable array position. Persistence actions
// resolve the accepted patch against their latest confirmed list at queue time.
class ProfileListController {
    #feedback;
    #guard;
    /** @param {ListDependencies} dependencies */
    constructor({ feedback, guard }) {
        this.#feedback = feedback;
        this.#guard = guard;
    }
    /** @param {ProfileListView} view */
    #blocked(view) {
        return view.homeState.proxyBusy || this.#guard.selectionPending(view.homeOperations);
    }
    /** @param {ProfileListView} view */
    beginDrag(view) {
        view.dragSelectedName = "";
        if (this.#blocked(view)) return;
        const profile = view.pfs.files[view.pfs.index];
        if (profile) view.dragSelectedName = profile.time;
    }
    /** @param {ProfileListView} view */
    endDrag(view) {
        // Reordering preserves the selected identity in the queued transition.
        view.dragSelectedName = "";
    }
    /** @param {ProfileListView} view @param {number} index */
    async edit(view, index) {
        const profile = view.pfs.files[index];
        if (!profile) return;
        const time = profile.time;
        const folder = view.profilesPath;
        const language = this.#feedback.labels();
        const data = [
            {
                key: "name",
                name: language.name(),
                required: true,
                value: typeof profile.name === "string" ? profile.name : ""
            },
            { key: "url", name: "URL", value: typeof profile.url === "string" ? profile.url : "" },
            {
                key: "headers",
                name: language.headers(),
                value: typeof profile.headers === "string" ? profile.headers : "",
                placeholder: "key1:value1\nkey2:value2"
            },
            {
                key: "interval",
                name: language.updateInterval(),
                value: typeof profile.interval === "number" ? profile.interval : 0,
                validate: (/** @type {string} */ value) =>
                    /^\d+$/.test(value) ? "" : language.updateIntervalMustBeInteger()
            },
            {
                key: "cron",
                name: `${language.updateCron()}Cron (UNIX)`,
                value: typeof profile.cron === "string" ? profile.cron : "",
                placeholder: "0 0 * * *"
            }
        ];
        try {
            const result = await view.$input({ title: language.editProfileInformation(), data });
            if (view.profilesPath !== folder || !view.pfs.files.some((entry) => entry.time === time)) return;
            await view.patchProfile({
                time,
                patch: {
                    name: result.name || "",
                    url: result.url || "",
                    interval: Number(result.interval || 0),
                    cron: result.cron || "",
                    headers: result.headers || ""
                }
            });
        } catch (error) {
            if (
                view.profilesPath === folder &&
                error &&
                typeof error === "object" &&
                "code" in error &&
                error.code === "CFW_PROFILE_SELECTION_UNKNOWN"
            )
                await this.#feedback.dialog({
                    type: "warning",
                    message: [language.profileUpdateFail(), language.profileStartupUnknown()].join("\n"),
                    buttons: [language.ok()]
                });
            // Dismissal retains the confirmed metadata.
        }
    }
    /** @param {ProfileListView} view @param {number} index */
    async remove(view, index) {
        if (this.#blocked(view)) return false;
        const profile = view.pfs.files[index];
        if (!profile) return false;
        const time = profile.time;
        const folder = view.profilesPath;
        const language = this.#feedback.labels();
        const response = await this.#feedback.dialog({
            type: "warning",
            message: `${language.askDelete()}"${profile.name}"?`,
            buttons: [language.no(), language.yes()]
        });
        if (response.response !== 1 || this.#blocked(view) || view.profilesPath !== folder) return;
        const current = view.pfs.files.findIndex((entry) => entry.time === time);
        if (current > -1) await view.deleteProfile({ index: current });
    }
}

module.exports = { ProfileListController };
