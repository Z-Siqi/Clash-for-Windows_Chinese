"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createStartupCoordinator } = require("../../main/src/renderer/features/home/startup-coordinator");
const { createHomeOperationMethods } = require("../../main/src/renderer/features/home/operation-workflow");
const { trackProfileRefresh } = require("../../main/src/shared/core/network/profile-refresh-state");

test("startup readiness waits for preparations arriving during apply and belongs to one Home", async () => {
    const startup = createStartupCoordinator();
    let finishPreparation, finishFirstApply;
    const calls = [];
    const home = {
        isInitializing: true,
        async refreshProfile(options) {
            calls.push(options);
            if (calls.length === 1)
                await new Promise((resolve) => {
                    finishFirstApply = resolve;
                });
            return { success: true, revision: calls.length };
        }
    };
    const other = { isInitializing: true };
    let ready = false;
    const readiness = startup.result(home).then((result) => {
        ready = true;
        return result;
    });
    const preparation = startup.prepare(
        home,
        () =>
            new Promise((resolve) => {
                finishPreparation = resolve;
            })
    );
    const applying = startup.apply(home);
    await Promise.resolve();
    assert.deepEqual(calls, []);
    startup.finish(other, { success: false });
    assert.equal(ready, false);
    finishPreparation();
    await preparation;
    while (!finishFirstApply) await Promise.resolve();
    await startup.prepare(home, () => {});
    assert.equal(ready, false);
    finishFirstApply();
    assert.deepEqual(await applying, { success: true, revision: 2 });
    assert.deepEqual(await readiness, { success: true, revision: 2 });
    assert.deepEqual(calls, [{ initializing: true }, { initializing: true }]);
});

test("operation rollback publishes confirmed state and releases the tray request after failure", async () => {
    const sends = [],
        alerts = [],
        changes = [];
    const methods = createHomeOperationMethods({
        electron: { ipcRenderer: { send: (...args) => sends.push(args) } },
        getLanguage: () => ({ failedConnectCore: () => "failed" }),
        notify() {
            assert.fail("an explicit failure uses its dialog");
        }
    });
    const home = {
        ...methods,
        proxyOperation: "",
        proxyTarget: null,
        proxyRequestId: null,
        isTunEnable: false,
        isMixinEnable: false,
        isSystemProxyOn: false,
        clashApi: {},
        settings: {},
        get proxyBusy() {
            return !!this.proxyOperation;
        },
        chagneIsTunEnable({ isTun }) {
            this.isTunEnable = isTun;
            changes.push(isTun);
        },
        async $nextTick() {
            trackProfileRefresh(
                this.clashApi,
                Promise.resolve(this.isTunEnable ? { success: false, message: "core rejected" } : { success: true })
            );
        },
        async $alert(options) {
            alerts.push(options);
        }
    };
    assert.equal(await home.requestProfileToggle("tun", true, 41), false);
    assert.deepEqual(changes, [true, false]);
    assert.equal(home.isTunEnable, false);
    const status = sends.filter(([channel]) => channel === "proxy-operation-state").map(([, state]) => state);
    assert.deepEqual(status, [
        { busy: true, operation: "tun", target: true, requestId: 41 },
        { busy: false, operation: "", target: null, requestId: 41 }
    ]);
    assert.equal(home.proxyRequestId, null);
    assert.deepEqual(
        sends.filter(([channel]) => channel === "tun-changed"),
        [["tun-changed", false]]
    );
    assert.deepEqual(alerts, [{ title: "TUN Mode", content: "core rejected" }]);
    assert.equal(await home.runProxyOperation("profile", async () => "next"), "next");
});
