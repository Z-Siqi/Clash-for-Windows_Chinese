"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { installPinRequestAudit } = require("../fixtures/electron-security-smoke/pin-request-audit");
const { registerWindowIpc } = require("../../main/src/main/features/window/register-window-ipc");
const { homePage } = require("../fixtures/home-page");

for (const accepted of [true, false]) {
    test(`pin smoke observes real requested targets and reported ${accepted ? "success" : "refusal"}`, async () => {
        const handlers = new Map(),
            calls = [],
            writes = [];
        const ipcMain = { handle: (channel, listener) => handlers.set(channel, listener) };
        installPinRequestAudit(ipcMain);
        let pinned = false;
        registerWindowIpc({
            ipcMain,
            platform: "win32",
            getMainWindow: () => ({
                setAlwaysOnTop(target) {
                    calls.push(target);
                    if (accepted) pinned = target;
                },
                isAlwaysOnTop: () => pinned
            })
        });
        const invoke = (_channel, ...args) => handlers.get("window")({}, ...args);
        const component = homePage({
            cache: { put: (...args) => writes.push(args) },
            keys: { IS_PIN_ENABLED: "pin" },
            electron: { ipcRenderer: { invoke } }
        }).components.StatusBar;
        const model = { ...component.data(), ...component.methods, pinSupported: true };
        await model.pinApp();
        assert.equal(model.isPinned, accepted);
        await model.pinApp();
        assert.equal(model.isPinned, false);
        assert.equal(model.pinPending, false);
        const report = await invoke("window", "getPinState");
        assert.deepEqual(calls, [true, !accepted], "a no-op control cannot pass by matching unchanged state");
        assert.deepEqual(report.smokePinRequests, [
            { target: true, reported: accepted },
            { target: !accepted, reported: false }
        ]);
        assert.deepEqual(writes, [
            ["pin", accepted],
            ["pin", false]
        ]);
        assert.equal(report.pinned, model.isPinned);
    });
}
