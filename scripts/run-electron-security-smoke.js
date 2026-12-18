"use strict";

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { spawn } = require("node:child_process");
const {
    readProtocolRegistration,
    assertProtocolRegistrationUnchanged
} = require("./security/protocol-registration-guard");

async function runElectronSecuritySmoke({
    binary,
    applicationRoot,
    timeout = 150000,
    spawnProcess = spawn,
    environment = process.env,
    registrationReader = readProtocolRegistration,
    removeTemporary = fs.rmSync
}) {
    const executable = path.resolve(binary);
    // A packaged app ignores the fixture argument and could open a real profile.
    if (
        !["resources/default_app.asar", "../Resources/default_app.asar"].some((relative) =>
            fs.existsSync(path.join(path.dirname(executable), relative))
        )
    ) {
        throw new Error("Security smoke requires an unpacked stock Electron runtime, not a packaged application");
    }
    const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-electron-smoke-result-"));
    const resultFile = path.join(temporary, "result.json");
    const env = {
        ...environment,
        CFW_SECURITY_SMOKE_RESULT: resultFile,
        CFW_SECURITY_SMOKE_PROFILE_ROOT: path.join(temporary, "profile")
    };
    delete env.ELECTRON_RUN_AS_NODE;
    if (applicationRoot) env.CFW_SECURITY_SMOKE_APP_ROOT = path.resolve(applicationRoot);
    else delete env.CFW_SECURITY_SMOKE_APP_ROOT;
    const fixture = path.resolve(__dirname, "../app/test/fixtures/electron-security-smoke");
    const registrationBefore = registrationReader();
    let child, result;
    const failures = [];
    try {
        result = await new Promise((resolve, reject) => {
            let settled = false;
            let timer;
            let poll;
            function finish(error, value) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                clearInterval(poll);
                error ? reject(error) : resolve(value);
            }
            function readResult() {
                if (!fs.existsSync(resultFile)) return false;
                try {
                    const result = JSON.parse(fs.readFileSync(resultFile, "utf8"));
                    if (!result.ok) finish(new Error(result.error || "Electron security smoke assertions failed"));
                    else finish(null, result);
                    return true;
                } catch (error) {
                    if (error instanceof SyntaxError) return false;
                    finish(error);
                    return true;
                }
            }
            env.CFW_SECURITY_SMOKE_LAUNCHED_AT = String(Date.now());
            // Windows STARTUPINFO/SW_HIDE suppresses the first production show().
            // Visible-start evidence must observe that first real window paint.
            child = spawnProcess(executable, [fixture], {
                env,
                windowsHide: !env.CFW_ACCEPTANCE_EVIDENCE,
                stdio: "ignore"
            });
            child.once("error", (error) => finish(error));
            child.once("exit", (code) => {
                if (!readResult()) finish(new Error(`Electron fixture exited before verification (${code})`));
            });
            poll = setInterval(readResult, 100);
            timer = setTimeout(() => finish(new Error("Electron security smoke timed out")), timeout);
        });
    } catch (error) {
        failures.push(error);
    } finally {
        try {
            await stopOwnedChild(child);
        } catch (error) {
            failures.push(error);
        }
        try {
            assertProtocolRegistrationUnchanged(registrationBefore, registrationReader());
        } catch (error) {
            failures.push(error);
        }
        try {
            removeTemporary(temporary, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
        } catch (error) {
            failures.push(new Error(`GUI fixture temporary cleanup failed (${error.code || "unknown"})`));
        }
    }
    if (failures.length) throw new AggregateError(failures, failures.map((error) => error.message).join("; "));
    return { ...result, protocolDefaultUnchanged: true, temporaryRemoved: !fs.existsSync(temporary) };
}

async function stopOwnedChild(child) {
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    await new Promise((resolve, reject) => {
        const timer = setTimeout(
            () => reject(new Error("Owned Electron child did not exit; fixture cleanup is incomplete")),
            10000
        );
        child.once("exit", () => {
            clearTimeout(timer);
            resolve();
        });
        try {
            child.kill();
        } catch (error) {
            clearTimeout(timer);
            reject(error);
        }
    });
}

if (require.main === module) {
    runElectronSecuritySmoke({ binary: process.argv[2], applicationRoot: process.argv[3] })
        .then((result) => {
            console.log(
                JSON.stringify({
                    ok: result.ok,
                    protocolRegistrationIntercepted: result.protocolRegistrationIntercepted,
                    protocolDefaultUnchanged: result.protocolDefaultUnchanged,
                    runtimeResources: result.runtimeResources,
                    connectionsPerformance: result.connectionsPerformance,
                    scriptWorkerIsolated: result.scriptWorkerIsolated,
                    allPagesRendered: result.navigation.allPagesRendered,
                    monacoEditingVerified: result.monacoEditingVerified,
                    uiRegressions: result.uiRegressions,
                    interactionAudit: result.interactionAudit?.counts,
                    ...result.isolation
                })
            );
        })
        .catch((error) => {
            console.error(error.message);
            process.exitCode = 1;
        });
}

module.exports = { runElectronSecuritySmoke };
