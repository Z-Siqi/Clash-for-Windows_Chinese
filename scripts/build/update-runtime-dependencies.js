"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { ownedPath } = require("./native-assets");
const { installLockedRuntime, updateRuntimeLock, reviewRuntimeDependencies } = require("./runtime-dependencies");

function updateRuntimeDependencies({
    root = path.resolve(__dirname, "../.."),
    install = installLockedRuntime,
    updateLock = updateRuntimeLock
} = {}) {
    const manifestFile = ownedPath(root, "app/main/runtime-dependencies-manifest.json");
    const manifestBytes = fs.readFileSync(manifestFile);
    const manifest = JSON.parse(manifestBytes.toString("utf8"));
    const packageFile = ownedPath(root, "app/main/package.json");
    const lockFile = ownedPath(root, "app/main/package-lock.json");
    const initialLockBytes = fs.readFileSync(lockFile);
    const stagingRoot = ownedPath(root, "app/build/dependencies/runtime-review");
    fs.mkdirSync(stagingRoot, { recursive: true });
    const stage = fs.mkdtempSync(path.join(stagingRoot, "install-"));
    try {
        fs.copyFileSync(packageFile, path.join(stage, "package.json"));
        fs.copyFileSync(lockFile, path.join(stage, "package-lock.json"));
        updateLock(stage);
        install(stage);
        const packageBytes = fs.readFileSync(path.join(stage, "package.json"));
        const lockBytes = fs.readFileSync(path.join(stage, "package-lock.json"));
        const updated = reviewRuntimeDependencies({
            directory: path.join(stage, "node_modules"),
            manifest,
            packageJson: JSON.parse(packageBytes.toString("utf8")),
            lock: JSON.parse(lockBytes.toString("utf8"))
        });
        if (
            !fs.readFileSync(packageFile).equals(packageBytes) ||
            !fs.readFileSync(lockFile).equals(initialLockBytes) ||
            !fs.readFileSync(manifestFile).equals(manifestBytes)
        )
            throw Error("Runtime review inputs changed during installation; no manifest was written");
        // Only review inputs change here. Normal preparation separately verifies
        // and publishes the locked tree, preserving unrecognized active files.
        fs.writeFileSync(lockFile, lockBytes);
        fs.writeFileSync(manifestFile, `${JSON.stringify(updated, null, 4)}\n`);
        return updated;
    } finally {
        fs.rmSync(stage, { recursive: true, force: true });
    }
}

if (require.main === module) {
    try {
        const result = updateRuntimeDependencies();
        console.log(
            `Runtime review pins updated: ${result.patchedTree.files} files; inspect lock and manifest before committing`
        );
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}

module.exports = { updateRuntimeDependencies };
