// @ts-check
"use strict";

const { ProfileFileMonitor } = require("../../main/src/renderer/features/profiles/profile-file-monitor");

/** @param {import("../../main/src/renderer/features/profiles/profile-file-monitor").ProfileMonitorDependencies} dependencies
 * @param {Pick<import("../../main/src/renderer/core/native/repository-client").ProfilesRepositoryClient, "modificationTimes" | "watch">} repository */
function checkProfileMonitoring(dependencies, repository) {
    new ProfileFileMonitor({ ...dependencies, repository });
    const invalidScheduler = {
        ...dependencies,
        timing: { ...dependencies.timing, scheduler: { add: () => 1, stop() {} } }
    };
    // @ts-expect-error The shared scheduler returns owned string identifiers.
    new ProfileFileMonitor(invalidScheduler);
    const invalidWatcher = {
        ...dependencies,
        repository: { modificationTimes: repository.modificationTimes, watch: () => ({}) }
    };
    // @ts-expect-error Every watcher must provide cleanup to its route owner.
    new ProfileFileMonitor(invalidWatcher);
}

/** @param {import("../../main/src/renderer/features/profiles/profile-selection-controller").SelectionDependencies} dependencies
 * @param {import("../../main/src/renderer/features/profiles/profile-selection-controller").ProfileSelectionView} view */
function checkProfileSelection(dependencies, view) {
    const {
        ProfileSelectionController
    } = require("../../main/src/renderer/features/profiles/profile-selection-controller");
    const owner = new ProfileSelectionController(dependencies);
    owner.select(view, 0);
    // @ts-expect-error Profile indices are numeric, even at an untrusted UI boundary.
    owner.select(view, "0");
    const invalidDialog = {
        ...dependencies,
        feedback: { ...dependencies.feedback, showDialog: async () => ({ response: "cancel" }) }
    };
    // @ts-expect-error Dialog results retain their numeric button identity.
    new ProfileSelectionController(invalidDialog);
}

/** @param {import("../../main/src/renderer/features/profiles/profile-download-controller").DownloadDependencies} dependencies
 * @param {import("../../main/src/renderer/features/profiles/profile-download-controller").DownloadView} view
 * @param {Pick<import("../../main/src/renderer/core/native/profile-download-client").ProfileDownloadClient, "downloadProfile">} client */
function checkProfileDownloads(dependencies, view, client) {
    const {
        ProfileDownloadController
    } = require("../../main/src/renderer/features/profiles/profile-download-controller");
    const owner = new ProfileDownloadController({
        ...dependencies,
        transport: { ...dependencies.transport, download: client.downloadProfile }
    });
    owner.update(view, { url: "https://example.invalid/profile" });
    // @ts-expect-error A URL cannot come from a numeric UI field.
    owner.update(view, { url: 1 });
    const invalidToken = { ...dependencies, transport: { ...dependencies.transport, CancelToken: () => ({}) } };
    // @ts-expect-error Cancellation tokens retain their constructor contract.
    new ProfileDownloadController(invalidToken);
}

/** @param {import("../../main/src/renderer/features/profiles/profile-display-policy").DisplayDependencies} dependencies */
function checkProfileDisplay(dependencies) {
    const { ProfileDisplayPolicy } = require("../../main/src/renderer/features/profiles/profile-display-policy");
    const owner = new ProfileDisplayPolicy(dependencies);
    owner.domain(undefined);
    owner.age("profile.yaml", { "profile.yaml": 0 }, new Date());
    // @ts-expect-error Modification times retain their numeric on-disk timestamp contract.
    owner.age("profile.yaml", { "profile.yaml": "missing" }, new Date());
    const invalidDates = { ...dependencies, dates: { ...dependencies.dates, relative: () => 1 } };
    // @ts-expect-error Date formatting must return display text.
    new ProfileDisplayPolicy(invalidDates);
}

/** @param {import("../../main/src/renderer/features/profiles/profile-file-editor").FileEditorDependencies} dependencies
 * @param {import("../../main/src/renderer/features/profiles/profile-file-editor").ProfileEditorView} view */
function checkProfileFileEditing(dependencies, view) {
    const { ProfileFileEditor } = require("../../main/src/renderer/features/profiles/profile-file-editor");
    const owner = new ProfileFileEditor(dependencies);
    owner.open(view, { time: "local.yml" });
    // @ts-expect-error File identity remains a string even at an editor boundary.
    owner.open(view, { time: 1 });
    const invalidEditor = { ...view, $diff: async () => ({ source: "edited" }) };
    // @ts-expect-error The Diff editor accepts and persists plain source text.
    owner.diff(invalidEditor, { time: "local.yml" });
}

module.exports = {
    checkProfileMonitoring,
    checkProfileSelection,
    checkProfileDownloads,
    checkProfileDisplay,
    checkProfileFileEditing
};

/** @param {import("../../main/src/renderer/features/profiles/profile-list-controller").ListDependencies} dependencies
 * @param {import("../../main/src/renderer/features/profiles/profile-list-controller").ProfileListView} view */
function checkProfileList(dependencies, view) {
    const { ProfileListController } = require("../../main/src/renderer/features/profiles/profile-list-controller");
    const owner = new ProfileListController(dependencies);
    owner.edit(view, 0);
    const invalidPatch = { ...view, patchProfile: (/** @type {{index: number}} */ payload) => payload.index };
    // @ts-expect-error Metadata patches resolve a filename rather than a stale list index.
    owner.edit(invalidPatch, 0);
}

module.exports.checkProfileList = checkProfileList;
