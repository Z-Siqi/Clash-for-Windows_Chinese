"use strict";

const fs = require("node:fs");
const { replaceContents } = require("./build/file-descriptor");
const path = require("node:path");
const os = require("node:os");
const { execFileSync } = require("node:child_process");
const { runElectronSecuritySmoke } = require("./run-electron-security-smoke");

const { samplingOptions } = require("../app/test/fixtures/electron-security-smoke/connection-sampling");
function summarize(values) {
    const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
    if (!sorted.length) return null;
    const middle = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
    return { min: sorted[0], median, max: sorted.at(-1), trials: sorted.length };
}

async function runAcceptance({
    binary,
    applicationRoot,
    directory,
    trials = 3,
    runSmoke = runElectronSecuritySmoke,
    environment = process.env
}) {
    if (!Number.isInteger(trials) || trials < 1 || trials > 20) throw Error("Trials must be an integer in 1..20");
    const { snapshotCount, extraTimeoutMs } = samplingOptions(environment);
    const output = path.resolve(directory);
    fs.mkdirSync(output, { recursive: true });
    // Never silently combine different runs or erase existing evidence.
    const reportFile = path.join(output, "report.json");
    const report = {
        revision: execFileSync("git", ["rev-parse", "HEAD"], {
            cwd: path.join(__dirname, ".."),
            encoding: "utf8"
        }).trim(),
        startedAt: new Date().toISOString(),
        application: applicationRoot ? path.resolve(applicationRoot) : "source",
        environment: {
            platform: process.platform,
            arch: process.arch,
            os: os.release(),
            cpu: os.cpus()[0]?.model,
            logicalCpus: os.cpus().length,
            ramBytes: os.totalmem(),
            launcherNode: process.version
        },
        scenario:
            "audited isolated real Electron app; fake loopback controller sends 100k snapshots at 1Hz; throughput is observed completion at offered rate, not core/proxy network throughput",
        trials: []
    };
    let descriptor;
    try {
        descriptor = fs.openSync(reportFile, "wx", 0o600);
    } catch (error) {
        if (error.code === "EEXIST") throw Error("Choose a fresh evidence directory");
        throw error;
    }
    try {
        for (let index = 0; index < trials; index++) {
            const trialDirectory = path.join(output, `trial-${index + 1}`);
            const result = await runSmoke({
                binary,
                applicationRoot,
                timeout: 210000 + extraTimeoutMs,
                environment: {
                    ...environment,
                    CFW_CONNECTIONS_PERF: "1",
                    CFW_ACCEPTANCE_EVIDENCE: trialDirectory,
                    CFW_SECURITY_SMOKE_SCREENSHOTS: trialDirectory
                }
            });
            if (!result.visualMatrixOnly && result.connectionsPerformance?.snapshots?.completed !== snapshotCount)
                throw Error("Electron returned an incomplete connection sample");
            report.trials.push({
                index: index + 1,
                measurementOnly: result.measurementOnly === true,
                visualMatrixOnly: result.visualMatrixOnly === true,
                ...result.acceptance,
                connections: result.connectionsPerformance,
                passed: {
                    ok: result.ok,
                    protocolDefaultUnchanged: result.protocolDefaultUnchanged,
                    temporaryRemoved: result.temporaryRemoved,
                    isolation: result.isolation,
                    navigation: result.navigation?.allPagesRendered,
                    monaco: result.monacoEditingVerified,
                    recovery: result.profileRecovery,
                    ui: result.uiRegressions,
                    interactions: result.interactionAudit?.counts,
                    resources: result.runtimeResources
                }
            });
            replaceContents(descriptor, JSON.stringify(report, null, 2));
            console.log(
                result.visualMatrixOnly
                    ? `Accepted visual trial ${index + 1}/${trials}: ${result.acceptance.visualMatrix.length} locale/theme combinations`
                    : `Accepted trial ${index + 1}/${trials}: first paint ${result.acceptance.coldStartMs}ms`
            );
        }
        report.summary = report.trials.every((trial) => trial.visualMatrixOnly)
            ? {
                  mode: "visual",
                  trials: report.trials.length,
                  localeThemeChecks: report.trials.map((trial) => trial.visualMatrix.length),
                  capturedScenes: report.trials.map((trial) => trial.scenes.length)
              }
            : {
                  coldStartMs: summarize(report.trials.map((trial) => trial.coldStartMs)),
                  idleWorkingSetKiB: summarize(report.trials.map((trial) => trial.idleMemory.workingSetSizeKiB)),
                  navigationWorkingSetKiB: summarize(
                      report.trials.map((trial) => trial.navigationMemory.workingSetSizeKiB)
                  ),
                  connectionsWorkingSetKiB: summarize(
                      report.trials.map((trial) => trial.connectionsMemory.workingSetSizeKiB)
                  ),
                  snapshotsPerSecond: summarize(report.trials.map((trial) => trial.connections.snapshots.perSecond)),
                  skippedSnapshots: summarize(report.trials.map((trial) => trial.connections.snapshots.skipped)),
                  maxRenderedRows: summarize(report.trials.map((trial) => trial.connections.snapshots.maxRows)),
                  searchMs: summarize(report.trials.map((trial) => trial.connections.searchMs)),
                  eventLoopMaxMs: summarize(report.trials.map((trial) => trial.connections.maxDelayMs)),
                  eventLoopP95Ms: summarize(report.trials.map((trial) => trial.connections.p95DelayMs))
              };
    } catch (error) {
        report.failure = error.message;
        throw error;
    } finally {
        report.finishedAt = new Date().toISOString();
        try {
            replaceContents(descriptor, JSON.stringify(report, null, 2));
        } finally {
            fs.closeSync(descriptor);
        }
    }
    return report;
}

if (require.main === module) {
    const [binary, directory, applicationRoot, count] = process.argv.slice(2);
    if (!binary || !directory) {
        console.error(
            "Usage: node scripts/run-electron-acceptance.js <stock-electron> <new-evidence-directory> [app-root-or-asar] [trials=3]"
        );
        process.exitCode = 1;
    } else
        runAcceptance({
            binary,
            directory,
            applicationRoot: applicationRoot === "source" ? undefined : applicationRoot,
            trials: count === undefined ? 3 : Number(count)
        })
            .then((report) => console.log(JSON.stringify(report.summary, null, 2)))
            .catch((error) => {
                console.error(error.message);
                process.exitCode = 1;
            });
}

module.exports = { runAcceptance, summarize };
