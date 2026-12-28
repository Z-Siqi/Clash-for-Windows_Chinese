// @ts-check
"use strict";

const fs = require("node:fs");
const { ProfileFileWatchers } = require("../../main/src/main/features/profiles/profile-file-watchers");

/** @param {import("../../main/src/main/features/profiles/profile-file-watchers").ProfileWatcherDependencies} dependencies */
function checkNativeProfileWatchers(dependencies) {
    new ProfileFileWatchers({
        ...dependencies,
        files: { ...dependencies.files, watch: (folder, changed) => fs.watch(folder, changed) }
    });
    const invalidWatcher = { ...dependencies, files: { ...dependencies.files, watch: () => ({ close() {} }) } };
    // @ts-expect-error Native watcher ownership requires an observable close event.
    new ProfileFileWatchers(invalidWatcher);
    const invalidSnapshot = {
        ...dependencies,
        snapshots: { ...dependencies.snapshots, load: async () => ({ files: [{ time: 1 }] }) }
    };
    // @ts-expect-error Profile filenames are validated strings at the repository boundary.
    new ProfileFileWatchers(invalidSnapshot);
}

module.exports = { checkNativeProfileWatchers };
