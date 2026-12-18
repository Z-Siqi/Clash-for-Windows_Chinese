"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { runAcceptance, summarize } = require("../../../scripts/run-electron-acceptance");

test("acceptance reports ranges and median without treating missing measurements as zero", () => {
    assert.deepEqual(summarize([300, NaN, 100, undefined, 200]), { min: 100, median: 200, max: 300, trials: 3 });
    assert.equal(summarize([]), null);
});

test("acceptance refuses to overwrite earlier evidence before launching Electron", async (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-evidence-test-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    fs.writeFileSync(path.join(directory, "report.json"), "original evidence");
    await assert.rejects(runAcceptance({ binary: "/missing/electron", directory }), /fresh evidence directory/);
    assert.equal(fs.readFileSync(path.join(directory, "report.json"), "utf8"), "original evidence");
    await assert.rejects(runAcceptance({ binary: "/missing/electron", directory, trials: 0 }), /integer in 1..20/);
});

test("visual acceptance retains visual checks and completes without connection performance measurements", async (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-visual-evidence-test-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const result = {
        ok: true,
        visualMatrixOnly: true,
        protocolDefaultUnchanged: true,
        temporaryRemoved: true,
        isolation: { rendererSandboxed: true },
        navigation: { allPagesRendered: true },
        monacoEditingVerified: true,
        acceptance: {
            coldStartMs: 19000,
            visualMatrix: [{ prefix: "en-light" }, { prefix: "zh-dark" }],
            scenes: [{ name: "initial-general" }]
        }
    };
    const report = await runAcceptance({
        binary: "/unused/electron",
        directory,
        trials: 1,
        environment: { CFW_ACCEPTANCE_VISUAL_MATRIX: "1" },
        runSmoke: async (options) => {
            assert.equal(options.environment.CFW_ACCEPTANCE_VISUAL_MATRIX, "1");
            return result;
        }
    });
    assert.deepEqual(report.summary, { mode: "visual", trials: 1, localeThemeChecks: [2], capturedScenes: [1] });
    assert.deepEqual(report.trials[0].visualMatrix, result.acceptance.visualMatrix);
    assert.deepEqual(report.trials[0].passed.isolation, result.isolation);
    assert.equal(report.trials[0].passed.navigation, true);
    assert.equal(report.trials[0].connections, undefined);
    assert.equal(report.failure, undefined);
    assert.ok(report.finishedAt);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, "report.json"))).summary, report.summary);
});

test("sustained load uses a bounded sample count and requires complete measurements", async (t) => {
    const { samplingOptions } = require("../fixtures/electron-security-smoke/connection-sampling");
    assert.equal(summarize([2, 1, 8, 5]).median, 3.5);
    assert.deepEqual(samplingOptions({}), { snapshotCount: 5, extraTimeoutMs: 0 });
    for (const value of ["4", "5.5", "3601", "invalid"])
        assert.throws(() => samplingOptions({ CFW_ACCEPTANCE_SNAPSHOTS: value }), /integer/);
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-load-evidence-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const environment = { CFW_ACCEPTANCE_SNAPSHOTS: "120" };
    await assert.rejects(
        runAcceptance({
            directory,
            environment,
            trials: 1,
            runSmoke: async ({ timeout }) => {
                assert.equal(timeout, 210000 + samplingOptions(environment).extraTimeoutMs);
                return { connectionsPerformance: { snapshots: { completed: 5 } } };
            }
        }),
        /incomplete connection sample/
    );
    assert.equal(JSON.parse(fs.readFileSync(path.join(directory, "report.json"))).trials.length, 0);
});
