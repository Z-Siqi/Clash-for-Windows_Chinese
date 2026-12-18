"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const release = require("../app/main/src/shared/core/release/release-config.json");
const { prepareNativeAssets } = require("./build/native-assets");
const { prepareMihomo } = require("./build/mihomo-dependency");
const { prepareRuntimeDependencies } = require("./build/runtime-dependencies");

function verifyDevelopmentRuntime(binary, run = spawnSync) {
    const executable = path.resolve(binary);
    if (
        !["resources/default_app.asar", "../Resources/default_app.asar"].some((relative) =>
            fs.existsSync(path.join(path.dirname(executable), relative))
        )
    ) {
        throw new Error("Development smoke requires a stock Electron runtime, not a packaged application");
    }
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const result = run(executable, ["--version"], { env, encoding: "utf8", windowsHide: true });
    const actual = result.stdout?.trim().replace(/^v/, "");
    if (result.status !== 0 || actual !== release.electronVersion) {
        throw new Error(
            `Development smoke requires Electron ${release.electronVersion}; reported ${actual || "unknown"}`
        );
    }
    return executable;
}

async function runDevelopmentSmoke({ binary }) {
    const executable = verifyDevelopmentRuntime(binary);
    prepareRuntimeDependencies();
    const root = path.resolve(__dirname, "..");
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-development-smoke-"));
    const environment = { ...process.env, CFW_BUILD_ROOT: temporary };
    for (const key of Object.keys(environment)) if (key.startsWith("CFW_SECURITY_SMOKE_")) delete environment[key];
    try {
        const platform = { win32: "win", darwin: "mac", linux: "linux" }[process.platform];
        const targetNames = [`${platform}-${process.arch}`];
        await prepareNativeAssets({ selectedTargets: targetNames });
        await prepareMihomo({ targetNames });
        for (const script of ["build-monaco.js", "build-renderer.js"]) {
            const result = spawnSync(process.execPath, [path.join(__dirname, "build", script)], {
                cwd: root,
                env: environment,
                stdio: "inherit",
                windowsHide: true
            });
            if (result.status !== 0) throw new Error(`Development asset build failed: ${script}`);
        }
        return await require("./run-electron-security-smoke").runElectronSecuritySmoke({
            binary: executable,
            environment
        });
    } finally {
        const resolved = path.resolve(temporary),
            prefix = path.resolve(os.tmpdir(), "cfw-development-smoke-");
        if (!resolved.startsWith(prefix)) throw new Error("Unexpected development smoke cleanup directory");
        fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
}

if (require.main === module) {
    if (!process.argv[2]) {
        console.error("Usage: npm run dev:smoke -- <stock-electron-binary>");
        process.exitCode = 1;
    } else
        runDevelopmentSmoke({ binary: process.argv[2] })
            .then((result) =>
                console.log(
                    JSON.stringify({
                        ok: result.ok,
                        protocolRegistrationIntercepted: result.protocolRegistrationIntercepted,
                        protocolDefaultUnchanged: result.protocolDefaultUnchanged,
                        temporaryRemoved: result.temporaryRemoved,
                        allPagesRendered: result.navigation.allPagesRendered
                    })
                )
            )
            .catch((error) => {
                console.error(error.message);
                process.exitCode = 1;
            });
}

module.exports = { verifyDevelopmentRuntime, runDevelopmentSmoke };
