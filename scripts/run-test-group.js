"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { prepareMihomo } = require("./build/mihomo-dependency");
const { prepareNativeAssets } = require("./build/native-assets");
const { prepareRuntimeDependencies } = require("./build/runtime-dependencies");

const allowedGroups = new Set(["unit", "integration", "architecture", "application", "all"]);
const group = process.argv[2];
if (!allowedGroups.has(group)) {
    console.error(`Expected one of: ${[...allowedGroups].join(", ")}`);
    process.exit(2);
}

const root = path.resolve(__dirname, "..");
const groups =
    group === "all" ? ["architecture", "integration", "unit"] : [group === "application" ? "integration" : group];
const applicationFiles = new Set([
    "core-api-compatibility.test.js",
    "profile-application.test.js",
    "renderer-store.test.js",
    "configuration-application.test.js",
    "dashboard-shortcut.test.js",
    "renderer-foundation.test.js",
    "renderer-components.test.js",
    "renderer-utilities.test.js"
]);
const files = groups.flatMap((name) => {
    // The child runs at root. Repeating the checkout path for every file can exceed the Windows command line limit.
    const directory = path.join("app", "test", name);
    return fs
        .readdirSync(path.join(root, directory))
        .filter((file) => file.endsWith(".test.js") && (group !== "application" || applicationFiles.has(file)))
        .sort()
        .map((file) => path.join(directory, file));
});
async function main() {
    prepareRuntimeDependencies();
    // Asset and Service Mode tests inspect every package, including foreign CPUs.
    await prepareNativeAssets();
    await prepareMihomo();
    // GitHub runners use /var aliases on macOS and 8.3 user names on Windows.
    // Fixtures and native child processes must agree on the physical home path.
    const env = { ...process.env };
    const temp = fs.realpathSync.native(os.tmpdir());
    if (process.platform === "win32") {
        for (const key of Object.keys(env)) if (/^(TMP|TEMP)$/i.test(key)) delete env[key];
        env.TEMP = env.TMP = temp;
    } else env.TMPDIR = temp;
    const result = spawnSync(process.execPath, ["--test", "--test-concurrency=1", ...files], {
        cwd: root,
        env,
        stdio: "inherit",
        windowsHide: true
    });
    process.exitCode = result.status === null ? 1 : result.status;
}

main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
});
