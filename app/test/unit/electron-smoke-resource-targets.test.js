"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const { resolveFixtureHost, nativeFixtureFiles } = require("../fixtures/electron-security-smoke/runtime-resources");
const { CORE_TYPES, resolveCoreBinaryPath } = require("../../main/src/shared/core/clash-core/core-selection");

test("source and ASAR GUI fixture identities and inputs match all supported native hosts", () => {
    const sourceTargets = ["win-x64", "win-arm64", "linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"];
    let index = 0;
    for (const platform of ["win32", "linux", "darwin"])
        for (const arch of ["x64", "arm64"]) {
            const resourcesPath = path.resolve(
                "fixture-package",
                platform === "darwin" ? "CFW.app/Contents/Resources" : "resources"
            );
            const host = resolveFixtureHost({ platform, arch, resourcesPath });
            assert.equal(host.sourceTarget, sourceTargets[index++]);
            const expectedExecutable =
                platform === "darwin"
                    ? path.resolve(resourcesPath, "../MacOS/Clash for Windows")
                    : path.resolve(resourcesPath, "..", platform === "linux" ? "cfw" : "Clash for Windows.exe");
            assert.equal(path.resolve(host.executable), expectedExecutable);
            const files = nativeFixtureFiles({
                platform,
                arch,
                resolveCoreBinaryPath,
                coreTypes: Object.values(CORE_TYPES)
            });
            assert.equal(files.length, platform === "win32" ? 4 : 3);
            assert.equal(
                files.some((file) => file.endsWith("wintun.dll")),
                platform === "win32"
            );
            for (const file of files) {
                assert.ok(
                    fs
                        .statSync(
                            path.resolve(__dirname, "../../build/native", host.sourceTarget, "static/files", file)
                        )
                        .isFile(),
                    `${platform}/${arch}: ${file}`
                );
            }
        }
    assert.throws(
        () => resolveFixtureHost({ platform: "linux", arch: "ia32", resourcesPath: "." }),
        /unsupported fixture host/
    );
});

test("GUI isolation fixture intercepts protocol registration and relaunch before production starts", () => {
    const Module = require("node:module"),
        originalLoad = Module._load;
    let installApplicationEffects;
    try {
        ({ installApplicationEffects } = require("../fixtures/electron-security-smoke/native-boundaries"));
    } finally {
        Module._load = originalLoad;
    }
    const realEffect = () => assert.fail("native registration, autostart and relaunch must remain faked");
    const app = { setLoginItemSettings: realEffect, setAsDefaultProtocolClient: realEffect, relaunch: realEffect };
    const effects = installApplicationEffects(app);
    assert.equal(app.setAsDefaultProtocolClient, effects.registerProtocol);
    assert.equal(app.relaunch, effects.relaunch);
    assert.equal(app.setAsDefaultProtocolClient("clash"), false);
    app.setLoginItemSettings({ openAtLogin: true });
    app.relaunch();
    assert.deepEqual(effects.protocolRegistrations, ["clash"]);
});
