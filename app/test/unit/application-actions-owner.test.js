"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { ApplicationActions } = require("../../main/src/renderer/features/application-state/actions");

test("Vuex action bindings expose only owned operations and retain grouped host dependencies", async () => {
    const calls = [];
    const owner = new ApplicationActions({
        paths: path,
        host: {
            invoke: async (...args) => {
                calls.push(args);
                return "temporary-fixture";
            }
        }
    });
    const actions = owner.bindings();
    assert.deepEqual(Object.keys(actions), ["getMode", "setMode", "getParserLogPath", "getScriptLogPath"]);
    const { getParserLogPath, getScriptLogPath } = actions;
    assert.equal(await getParserLogPath(), path.join("temporary-fixture", "cfw-parser.log"));
    assert.equal(await getScriptLogPath(), path.join("temporary-fixture", "cfw-script.log"));
    assert.deepEqual(calls, [
        ["app", "getPath", "temp"],
        ["app", "getPath", "temp"]
    ]);
});

test("routing action publication waits for actual controller acknowledgement", async () => {
    let finish;
    const commits = [];
    const owner = new ApplicationActions({ paths: path, host: { invoke: async () => "" } });
    const actions = owner.bindings();
    const context = {
        state: { settings: { proxyCore: "mihomo" } },
        getters: {
            clashApi: {
                patchConfig: () =>
                    new Promise((resolve) => {
                        finish = resolve;
                    })
            }
        },
        commit: (...args) => commits.push(args)
    };
    const operation = actions.setMode(context, { mode: "script" });
    assert.deepEqual(commits, []);
    finish({ status: 204 });
    assert.equal(await operation, true);
    assert.deepEqual(commits, [["CHANGE_MODE", { mode: "rule" }]]);
});
