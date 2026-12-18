"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const { copyNativeBinary } = require("../fixtures/copy-native-binary");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");

const root = path.resolve(__dirname, "../../..");
const targets = {
    "win32:x64": "app/build/native/win-x64/static/files/win/x64/clash-win64.exe",
    "win32:arm64": "app/build/native/win-arm64/static/files/win/arm64/clash-win-arm64.exe",
    "linux:x64": "app/build/native/linux-x64/static/files/linux/x64/clash-linux",
    "linux:arm64": "app/build/native/linux-arm64/static/files/linux/arm64/clash-linux",
    "darwin:x64": "app/build/native/darwin-x64/static/files/darwin/x64/clash-darwin",
    "darwin:arm64": "app/build/native/darwin-arm64/static/files/darwin/arm64/clash-darwin"
};
const relativeBinary = targets[`${process.platform}:${process.arch}`];
if (!relativeBinary) {
    console.log(`Legacy Clash config smoke: SKIP (${process.platform}/${process.arch})`);
    process.exit(0);
}

const config = path.join(root, "app/test/fixtures/legacy-clash.yaml");
const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-legacy-clash-smoke-"));
const binary = copyNativeBinary(path.join(root, relativeBinary), home);
try {
    fs.copyFileSync(
        path.join(root, "app/build/native/win-x64/static/files/default/Country.mmdb"),
        path.join(home, "Country.mmdb")
    );
    const result = spawnSync(binary, ["-t", "-d", home, "-f", config], {
        encoding: "utf8",
        windowsHide: true
    });
    assert.equal(result.status, 0, result.stderr || result.stdout || result.error);
    console.log("Legacy Clash config smoke: PASS");
} finally {
    fs.rmSync(home, { recursive: true, force: true });
}
