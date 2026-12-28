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
            assert.deepEqual(await operation, {
                success: false,
                coreState: "not-submitted",
                message: "profileSettingsUnsaved"
            });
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

test("repeated settings write failures retain earlier warnings without duplicating notices", async () => {
    const item = fixture();
    item.home.profilesPath = "test";
    item.home.profileActivation = {
        phase: "applied",
        runningTime: "a.yaml",
        directory: "test",
        coreRevision: item.home.coreRunRevision,
        warnings: ["earlier"]
    };
    for (let i = 0; i < 2; i++) {
        const operation = item.page.methods.refreshProfile.call(item.home);
        item.fail();
        assert.equal((await operation).coreState, "not-submitted");
        assert.equal(item.home.profileActivation.message, "profileSettingsUnsaved");
        assert.equal(item.home.profileActivation.runningTime, "a.yaml");
        assert.deepEqual(item.home.profileActivation.warnings, ["earlier"]);
    }
    assert.deepEqual(item.calls, []);
});

test("a pending card from another directory or core cannot turn a settings refusal into an uncertain PUT", async () => {
    for (const fault of ["directory", "core"]) {
        const item = fixture();
        item.home.profilesPath = "current";
        item.home.profileActivation = {
            phase: "applying",
            directory: fault === "directory" ? "retired" : "current",
            coreRevision: fault === "core" ? -1 : item.home.coreRunRevision,
            pendingTime: "old.yaml",
            message: "private old error"
        };
        const operation = item.page.methods.refreshProfile.call(item.home);
        item.fail();
        assert.equal((await operation).coreState, "not-submitted");
        assert.equal(item.home.profileActivation.directory, "current");
        assert.equal(item.home.profileActivation.coreRevision, item.home.coreRunRevision);
        assert.equal(item.home.profileActivation.message, "profileSettingsUnsaved");
        assert.equal(item.home.profileActivation.pendingTime, undefined);
    }
});

test("unexpected background application errors report a single safe unknown outcome and release startup", async () => {
    for (const trigger of ["startup", "resume", "reconnect", "interface"]) {
        const page = homePage({
            refreshRendererProfile: async () => {
                throw Error("private raw failure");
            }
        });
        const model = {
            ...page.data(),
            ...page.methods,
            isInitializing: trigger === "startup",
            clashStatus: "connected",
            createClashCoreRuntime: () => ({ getStatus: async () => ({ connected: true }) }),
            profilesPath: "profiles",
            settings: {},
            profiles: { index: 0, files: [{ time: "a.yaml" }] },
            clashApi: {},
            setIsLaunching() {},
            checkMixedPortConflict: async () => {}
        };
        if (trigger === "startup") await model.applyStartupProfile();
        else if (trigger === "resume") await page.watch.isAppSuspend.call(model, false);
        else if (trigger === "reconnect") await page.watch.clashStatus.call(model, "connected");
        else await page.watch.finalInterfaceName.call(model);
        assert.equal(model.profileActivation?.phase, "unknown");
        assert.equal(model.profileActivation.message, "profileCoreUnknown");
        assert.equal(model.profileApplyCount, 0);
        assert.ok(!JSON.stringify(model.profileActivation).includes("private"));
    }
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
        changeIsTunEnable({ isTun }) {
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

test("the assembled Home toggle validates the confirmed Mixin draft exactly once and respects failure", async () => {
    const { pageOptions } = require("../fixtures/renderer-pages");
    for (const accepted of [true, false]) {
        const validations = [];
        const page = pageOptions(
            { mixin: () => "Mixin" },
            {
                validateMixinCode: async (...args) => {
                    validations.push(args);
                    if (!accepted) throw Error("rejected");
                }
            }
        ).home;
        const item = toggleFixture();
        item.home.settings = { mixinType: 1, mixinCode: "before" };
        const operation = page.methods.requestProfileToggle.call(item.home, "mixin", true);
        assert.deepEqual(validations, []);
        item.home.settings.mixinCode = "after";
        item.finish();
        assert.equal(await operation, accepted);
        assert.deepEqual(validations, [["after"]]);
        assert.deepEqual(item.effects, accepted ? [["mixin", true]] : []);
        assert.equal(item.alerts.length, accepted ? 0 : 1);
        assert.equal(item.home.proxyBusy, false);
    }
});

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
