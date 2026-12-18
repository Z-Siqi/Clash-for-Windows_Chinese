"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { SettingsActions } = require("../../main/src/renderer/features/settings/settings-actions");

function fixture(modeResult) {
    const events = [];
    const view = {
        settings: { proxyCore: "clash" },
        homeState: { mode: "script" },
        patchSettings: async (patch) => events.push(["patch", patch]),
        homeOperations: {
            runProxyOperation: (_name, action) => action(),
            switchMode: async (mode) => {
                events.push(["mode", mode]);
                return modeResult;
            },
            handlerRestartClash: async () => events.push(["restart"])
        }
    };
    const actions = new SettingsActions(view, {
        supportsScriptMode: (core) => core === "clash",
        electron: { ipcRenderer: { send: () => events.push(["publish"]) } }
    });
    return { actions, events };
}

test("a rejected script-mode change prevents switching to a core without script support", async () => {
    const { actions, events } = fixture(false);
    assert.equal(await actions.handleProxyCoreChange(1), false);
    assert.deepEqual(events, [["mode", "rule"]]);
});

test("a confirmed routing change permits the core switch", async () => {
    const { actions, events } = fixture(true);
    assert.equal(await actions.handleProxyCoreChange(1), true);
    assert.deepEqual(events, [["mode", "rule"], ["patch", { obj: { proxyCore: "mihomo" } }], ["publish"], ["restart"]]);
});
