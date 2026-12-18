"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { verifyDevelopmentRuntime, runDevelopmentSmoke } = require("../../../scripts/run-electron-development");
const { electronVersion } = require("../../main/src/shared/core/release/release-config.json");

test("development launcher refuses packaged executables and unpinned stock versions before building or opening data", async (t) => {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-development-launcher-test-"));
    t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
    const executable = path.join(temporary, "electron");
    await assert.rejects(runDevelopmentSmoke({ binary: executable }), /stock Electron runtime/);
    fs.mkdirSync(path.join(temporary, "resources"));
    fs.writeFileSync(path.join(temporary, "resources/default_app.asar"), "fixture");
    assert.throws(
        () => verifyDevelopmentRuntime(executable, () => ({ status: 0, stdout: "v1.0.0" })),
        /requires Electron/
    );
    assert.equal(
        verifyDevelopmentRuntime(executable, (binary, args, options) => {
            assert.equal(binary, executable);
            assert.deepEqual(args, ["--version"]);
            assert.equal(options.env.ELECTRON_RUN_AS_NODE, undefined);
            return { status: 0, stdout: `v${electronVersion}\n` };
        }),
        executable
    );
});

test("development launcher recognizes the stock macOS bundle resource topology", (t) => {
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-development-macos-test-"));
    t.after(() => fs.rmSync(temporary, { recursive: true, force: true }));
    const executable = path.join(temporary, "Electron.app/Contents/MacOS/Electron");
    fs.mkdirSync(path.join(temporary, "Electron.app/Contents/Resources"), { recursive: true });
    fs.writeFileSync(path.join(temporary, "Electron.app/Contents/Resources/default_app.asar"), "fixture");
    assert.equal(
        verifyDevelopmentRuntime(executable, () => ({ status: 0, stdout: `v${electronVersion}` })),
        executable
    );
});
