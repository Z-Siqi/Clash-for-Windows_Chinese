"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { runUiProbe } = require("../fixtures/electron-security-smoke/probe-error-boundary");
const { installUiFailureSignals } = require("../fixtures/electron-security-smoke/probe-failure-signals");

test("browser probe success remains unchanged and the boundary is self-contained when serialized", async () => {
    const result = await vm.runInNewContext(
        `(${runUiProbe.toString()})(async () => ({passed: true}), () => 'settings')`
    );
    assert.equal(result.ok, true);
    assert.equal(result.value.passed, true);
});

test("undefined page rejections produce a fixed phase and safe code instead of Electron's generic script error", async () => {
    const result = await runUiProbe(
        async () => {
            throw undefined;
        },
        () => "profiles-diff-editor"
    );
    assert.deepEqual(result, {
        ok: false,
        failure: { stage: "profiles-diff-editor", kind: "ThrownValue", code: "UI_EMPTY_REJECTION", location: "" }
    });
});

test("probe diagnostics never expose messages, arbitrary codes, paths or complete exception stacks", async () => {
    const error = new TypeError("PRIVATE_SENTINEL Bearer PRIVATE_SENTINEL");
    error.code = "PRIVATE_SENTINEL";
    error.stack = "PRIVATE_SENTINEL https://PRIVATE_SENTINEL/config\n at <anonymous>:54:19";
    const result = await runUiProbe(
        async () => {
            throw error;
        },
        () => "PRIVATE_SENTINEL"
    );
    assert.deepEqual(result, {
        ok: false,
        failure: { stage: "unknown", kind: "TypeError", code: "UI_PROBE_REJECTED", location: "<anonymous>:54:19" }
    });
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_SENTINEL|Bearer|https/);
});

test("known public persistence codes remain useful and unreadable error properties fail closed", async () => {
    const known = await runUiProbe(
        async () => {
            throw { code: "CFW_SETTINGS_PERSIST_FAILED", name: "Error" };
        },
        () => "security-url-editor"
    );
    assert.equal(known.failure.code, "CFW_SETTINGS_PERSIST_FAILED");
    const inaccessible = new Proxy(
        {},
        {
            get() {
                throw Error("PRIVATE_SENTINEL");
            }
        }
    );
    const result = await runUiProbe(
        async () => {
            throw inaccessible;
        },
        () => {
            throw Error("PRIVATE_SENTINEL");
        }
    );
    assert.equal(result.failure.stage, "unknown");
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_SENTINEL/);
});

test("profile fade failures expose only bounded numeric samples with fixed labels", async () => {
    const error = Object.assign(Error("PRIVATE_SENTINEL"), {
        code: "CFW_UI_PROFILE_FADE",
        samples: [
            ["slow-fading", 0.82523, 580.6],
            ["PRIVATE_SENTINEL", 0.5, 1],
            ["initial", "PRIVATE_SENTINEL", 1],
            ["recovered", Infinity, 1],
            ["slow-start", 1, -1],
            ["slow-delay", 1, 210001]
        ]
    });
    const context = vm.createContext({ error });
    const result = await vm.runInContext(
        `(${runUiProbe.toString()})(async () => {throw error}, () => 'profiles-locks')`,
        context
    );
    assert.equal(result.failure.code, "CFW_UI_PROFILE_FADE");
    assert.equal(JSON.stringify(result.failure.fade), JSON.stringify([["slow-fading", 0.8252, 581]]));
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_SENTINEL|Infinity/);
    error.samples = new Proxy([], {
        get() {
            throw Error("PRIVATE_SENTINEL");
        }
    });
    const inaccessible = await runUiProbe(
        async () => {
            throw error;
        },
        () => "profiles-locks"
    );
    assert.equal(inaccessible.failure.fade, undefined);
});

test("profile fade identity diagnostics admit only fixed booleans and bounded counts", async () => {
    const error = Object.assign(Error("PRIVATE_SENTINEL"), {
        code: "CFW_UI_PROFILE_FADE",
        samples: [
            [
                "slow-fading",
                1,
                580,
                {
                    isConnected: true,
                    blocked: false,
                    itemCur: false,
                    proxyBusy: true,
                    selectedIndex: 0,
                    loadingCount: 1,
                    url: "PRIVATE_SENTINEL"
                }
            ],
            ["slow-faded", 1, 780, { isConnected: "PRIVATE_SENTINEL", selectedIndex: -2, loadingCount: Infinity }]
        ]
    });
    const result = await vm.runInNewContext(
        `(${runUiProbe.toString()})(async () => { throw error; }, () => 'profiles-locks')`,
        { error }
    );
    assert.deepEqual(JSON.parse(JSON.stringify(result.failure.fade)), [
        [
            "slow-fading",
            1,
            580,
            { isConnected: true, blocked: false, itemCur: false, proxyBusy: true, selectedIndex: 0, loadingCount: 1 }
        ],
        ["slow-faded", 1, 780]
    ]);
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE_SENTINEL|Infinity|url/);
});

test("private-world failure signals retain only sanitized failure metadata and never suppress browser events", async () => {
    const listeners = new Map();
    const context = vm.createContext({
        window: { addEventListener: (name, callback) => listeners.set(name, callback) },
        __cfwUiOperation: "settings-code-editor"
    });
    vm.runInContext(`(${installUiFailureSignals.toString()})(${runUiProbe.toString()})`, context);
    const error = new TypeError("PRIVATE_SENTINEL");
    let prevented = false;
    listeners.get("error")({
        error,
        preventDefault() {
            prevented = true;
        }
    });
    listeners.get("unhandledrejection")({
        reason: undefined,
        preventDefault() {
            prevented = true;
        }
    });
    const snapshot = await vm.runInContext("globalThis.__cfwUiFailureSignals.snapshot()", context);
    assert.equal(snapshot.errorCount, 1);
    assert.equal(snapshot.rejectionCount, 1);
    assert.equal(snapshot.failures[0].stage, "settings-code-editor");
    assert.equal(snapshot.failures[1].code, "UI_EMPTY_REJECTION");
    assert.equal(prevented, false);
    assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE_SENTINEL/);
});
