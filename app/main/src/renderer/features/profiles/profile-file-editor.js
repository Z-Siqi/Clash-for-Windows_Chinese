// @ts-check
"use strict";

/** @typedef {import("../../../shared/core/ipc/contracts").ProfileEntry} ProfileEntry */
/** @typedef {{initialized: false} | {initialized: true, base: string, change: string}} DiffSnapshot */
/** @typedef {{type?: "warning", message: string, buttons: string[], defaultId?: number}} EditorDialog */
/** @typedef {import("./profile-view-contracts").EditorLabels} EditorLabels */
/** @typedef {import("./profile-view-contracts").ProfileEditorView} ProfileEditorView */
/** @typedef {import("./profile-view-contracts").FileEditorDependencies} FileEditorDependencies */
/** @typedef {{folder: string, current: () => boolean}} EditorOperation */

// Every editor owns its starting folder and route session. Awaited reads or
// dialogs must never redirect an accepted write into a different data directory.
class ProfileFileEditor {
    #repository;
    #feedback;
    /** @type {WeakMap<ProfileEditorView, {active: boolean}>} */
    #sessions = new WeakMap();
    /** @param {FileEditorDependencies} dependencies */
    constructor({ repository, feedback }) {
        this.#repository = repository;
        this.#feedback = feedback;
    }
    /** @param {ProfileEditorView} view */
    activate(view) {
        if (this.#sessions.get(view)?.active === false) this.#sessions.delete(view);
    }
    /** @param {ProfileEditorView} view */
    retire(view) {
        const session = this.#sessions.get(view);
        if (session) session.active = false;
        else this.#sessions.set(view, { active: false });
    }
    /** @param {ProfileEditorView} view @returns {EditorOperation} */
    #operation(view) {
        let session = this.#sessions.get(view);
        if (!session) {
            session = { active: true };
            this.#sessions.set(view, session);
        }
        const owned = session;
        const folder = view.profilesPath;
        return {
            folder,
            current: () => owned.active && this.#sessions.get(view) === owned && view.profilesPath === folder
        };
    }
    /** @param {ProfileEditorView} view @param {ProfileEntry} profile @param {boolean} [externally] */
    async open(view, profile, externally = false) {
        const operation = this.#operation(view);
        if (!operation.current()) return;
        const { folder } = operation;
        if (externally) {
            await this.#repository.openProfile(folder, profile.time);
            return;
        }
        let source;
        try {
            source = await this.#repository.readProfile(folder, profile.time);
        } catch {
            if (!operation.current()) return;
            const labels = this.#feedback.labels();
            await this.#feedback.dialog({ message: labels.profileReadFailed(), buttons: [labels.ok()] });
            return;
        }
        if (!operation.current()) return;
        let edit;
        try {
            edit = await view.$code({ code: source, fontSize: view.settings.editorFontSize });
        } catch {
            return; // The editor rejects when dismissed.
        }
        if (!edit || typeof edit.code !== "string" || !operation.current()) return;
        try {
            await this.#repository.writeProfile(folder, profile.time, edit.code, undefined, source);
        } catch {
            if (!operation.current()) return;
            // The file may already have been replaced when the reply was lost.
            const labels = this.#feedback.labels();
            const { response } = await this.#feedback.dialog({
                message: labels.profileSaveUnconfirmed(),
                buttons: [labels.profileViewDraft(), labels.close()]
            });
            if (response !== 0 || !operation.current()) return;
            // Keep a failed draft available for copying without opening a
            // second write against an unreviewed replacement file.
            try {
                await view.$code({ code: edit.code, readOnly: true, fontSize: view.settings.editorFontSize });
            } catch {
                // Closing the read-only draft dismisses its dialog.
            }
        }
    }
    /** @param {ProfileEditorView} view @param {ProfileEntry} profile */
    async diff(view, profile) {
        const operation = this.#operation(view);
        if (!operation.current()) return;
        const language = this.#feedback.labels();
        let snapshot = await this.#repository.readDiff(operation.folder, profile.time);
        if (!operation.current()) return;
        const initialized = snapshot.initialized;
        const [selection] = await view.$select({
            title: language.diffTitle(),
            html: `${language.diffDescribe()} <a href="https://web.archive.org/web/20230304232259/docs.cfw.lbyczf.com/contents/diff.html">${language.docs()}</a>`,
            items: initialized ? language.makeChangesAndDelete() : [language.initDiffFiles()],
            itemStyles: initialized ? [{}, { color: "mc" }] : []
        });
        if (!operation.current()) return;
        if (initialized) {
            if (selection === 0 && snapshot.initialized) await this.#editDiff(view, profile, snapshot, operation);
            else if (selection === 1) {
                const response = await this.#feedback.dialog({
                    type: "warning",
                    message: `${language.askDelete()}${language.diffFiles()}?`,
                    buttons: [language.no(), language.yes()]
                });
                if (response.response === 1 && operation.current())
                    await this.#repository.deleteDiff(operation.folder, profile.time);
            }
        } else {
            snapshot = await this.#repository.initializeDiff(operation.folder, profile.time);
            if (operation.current()) await this.#editDiff(view, profile, snapshot, operation);
        }
    }
    /** @param {ProfileEditorView} view @param {ProfileEntry} profile @param {{base: string, change: string}} snapshot @param {EditorOperation} operation */
    async #editDiff(view, profile, snapshot, operation) {
        const source = await view.$diff({ base: snapshot.base, change: snapshot.change });
        if (!operation.current()) return;
        await this.#repository.writeDiff(operation.folder, profile.time, source);
        if (!operation.current()) return;
        const language = this.#feedback.labels();
        const response = await this.#feedback.dialog({
            message: language.requestRefresh(),
            buttons: language.requestRefreshOption(),
            defaultId: 0
        });
        if (response.response === 0 && operation.current())
            view.updateSubscription(profile, { ignoreSelectAfterUpdated: true });
    }
}

module.exports = { ProfileFileEditor };
