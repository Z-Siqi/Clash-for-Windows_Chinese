"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { homePage } = require("../fixtures/home-page");
const { createHomeOperationMethods } = require("../../main/src/renderer/features/home/operation-workflow");
const { trackProfileRefresh } = require("../../main/src/shared/core/network/profile-refresh-state");

function fixture() {
    const calls = [];
    let finish, fail;
    const page = homePage({
        refreshRendererProfile: async (home) => {
            calls.push(home.settings.proxyCore);
            return { success: true };
        }
    });
    const home = {
        ...page.data(),
        settings: { proxyCore: "mihomo" },
        isInitializing: false,
        flushSettings: () =>
            new Promise((resolve, reject) => {
                finish = resolve;
                fail = reject;
            })
    };
    return { page, home, calls, finish: () => finish(), fail: () => fail(Error("write failed")) };
}

test("profile apply reads preferences only after durable settings and retains its immediate operation guard", async () => {
    const item = fixture();
    const operation = item.page.methods.refreshProfile.call(item.home);
    assert.equal(item.home.profileApplyCount, 1);
    assert.deepEqual(item.calls, []);
    item.home.settings.proxyCore = "clash";
    item.finish();
    assert.equal((await operation).success, true);
    assert.deepEqual(item.calls, ["clash"]);
    assert.equal(item.home.profileApplyCount, 0);
});

test("failed settings writes and teardown during persistence never send profile configuration to Core", async () => {
    for (const teardown of [false, true]) {
        const item = fixture();
        const operation = item.page.methods.refreshProfile.call(item.home);
        if (teardown) {
            item.home.stopping = true;
            item.finish();
            assert.equal((await operation).success, false);
        } else {
            item.fail();
            await assert.rejects(operation, /write failed/);
        }
        assert.deepEqual(item.calls, []);
        assert.equal(item.home.profileApplyCount, 0);
    }
});

test("a new selection invalidates profile preparation still waiting for settings durability", async () => {
    const item = fixture();
    const preparing = item.page.methods.refreshProfile.call(item.home);
    item.page.methods.invalidateProfileRefresh.call(item.home);
    item.finish();
    assert.deepEqual(await preparing, { success: false, message: null, superseded: true });
    assert.deepEqual(item.calls, []);
    assert.equal(item.home.profileApplyCount, 0);
});

function toggleFixture() {
    let finish, fail;
    const effects = [],
        alerts = [],
        validations = [];
    const methods = createHomeOperationMethods({
        electron: { ipcRenderer: { send() {} } },
        getLanguage: () => ({ mixin: () => "Mixin", failedConnectCore: () => "failed" }),
        notify() {},
        prepareMixin: async (settings) => validations.push(settings.mixinText)
    });
    const home = {
        ...methods,
        settings: { mixinText: "old" },
        isTunEnable: false,
        isMixinEnable: false,
        proxyOperation: "",
        proxyTarget: null,
        proxyRequestId: null,
        clashApi: {},
        get proxyBusy() {
            return !!this.proxyOperation;
        },
        flushSettings: () =>
            new Promise((resolve, reject) => {
                finish = resolve;
                fail = reject;
            }),
        changeIsMixinEnable({ isMixin }) {
            this.isMixinEnable = isMixin;
            effects.push(["mixin", isMixin]);
        },
        chagneIsTunEnable({ isTun }) {
            this.isTunEnable = isTun;
            effects.push(["tun", isTun]);
        },
        async $nextTick() {
            trackProfileRefresh(this.clashApi, Promise.resolve({ success: true }));
        },
        async $alert(options) {
            alerts.push(options);
        }
    };
    return { home, effects, validations, alerts, finish: () => finish(), fail: () => fail(Error("write failed")) };
}

test("a rapid Mixin or TUN enable reserves once and waits for pending preference durability before validation or effects", async () => {
    for (const kind of ["mixin", "tun"]) {
        const item = toggleFixture();
        const operation = item.home.requestProfileToggle(kind, true);
        assert.equal(item.home.proxyBusy, true);
        assert.equal(await item.home.requestProfileToggle(kind, true), false);
        assert.deepEqual(item.effects, []);
        assert.deepEqual(item.validations, []);
        item.home.settings.mixinText = "confirmed";
        item.finish();
        assert.equal(await operation, true);
        assert.deepEqual(item.effects, [[kind, true]]);
        assert.deepEqual(item.validations, kind === "mixin" ? ["confirmed"] : []);
        assert.equal(item.home.proxyBusy, false);
    }
});

test("failed settings and teardown retire a reserved toggle before validation and configuration changes", async () => {
    for (const teardown of [false, true]) {
        const item = toggleFixture();
        const operation = item.home.requestProfileToggle("mixin", true);
        if (teardown) {
            item.home.stopping = true;
            item.finish();
        } else item.fail();
        assert.equal(await operation, false);
        assert.deepEqual(item.effects, []);
        assert.deepEqual(item.validations, []);
        assert.equal(item.alerts.length, teardown ? 0 : 1);
        assert.equal(item.home.proxyBusy, false);
    }
});

test("profile click presentation reserves synchronously while the apply boundary waits for preferences", async () => {
    const item = toggleFixture();
    const operation = item.home.requestProfileSelection(async () => {
        item.effects.push(["loading", 0]);
        await item.home.flushSettings();
        item.effects.push(["apply", 0]);
        return true;
    });
    assert.equal(item.home.proxyBusy, true);
    assert.deepEqual(item.effects, [["loading", 0]]);
    assert.equal(await item.home.requestProfileSelection(() => assert.fail("competing profile selection")), false);
    item.finish();
    assert.equal(await operation, true);
    assert.deepEqual(item.effects, [
        ["loading", 0],
        ["apply", 0]
    ]);
});
