"use strict";
const test = require("node:test"),
    assert = require("node:assert/strict");
const { GeneralStatusController } = require("../../main/src/renderer/features/clash-core/general-status-controller");
const { GeneralServiceController } = require("../../main/src/renderer/features/clash-core/general-service-controller");
function fixture(api = {}) {
    const failures = [],
        firewall = [];
    const view = {
        clashPath: "old-home",
        filesPath: "files",
        settings: { proxyCore: "clash" },
        clashStatus: "connected",
        homeState: {},
        confData: {},
        clashCoreVersion: "",
        clashApi: {
            isReady: () => true,
            getVersion: async () => ({ status: 200, data: { version: "fixture" } }),
            ...api
        },
        setIsFirewallRuleExist: (value) => firewall.push(value)
    };
    const dependencies = {
        platform: { isWindows: () => false },
        connectedStatus: "connected",
        getTapInstalled: async () => false,
        service: { needUpdate: async () => false },
        firewall: { status: async () => true },
        coreConfigRepository: { metadata: async () => ({ geoipModifiedAt: 1 }) },
        moment: () => ({ format: () => "formatted" }),
        reportFailure: (code) => failures.push(code)
    };
    return { view, dependencies, failures, firewall, controller: new GeneralStatusController(view, dependencies) };
}
test("General ignores a network profile without a current TUN report target", async () => {
    let reads = 0;
    const { controller, view } = fixture({
        async getConfig() {
            reads++;
            return { status: 200, data: { tun: { enable: true } } };
        }
    });
    view.networkProfile = {};
    view.tunReportTarget = null;
    await controller.setupComponent();
    assert.equal(view.reportedTun, null);
    await controller.refreshTunStatus();
    assert.equal(reads, 1);
    assert.equal(view.reportedTun, null);
});
test("General observes only explicit TUN booleans from the current core, page and application", async () => {
    let response;
    const { controller, view } = fixture({ getConfig: async () => response });
    view.tunReportTarget = {};
    response = { status: 200, data: { tun: { enable: true } } };
    await controller.setupComponent();
    assert.equal(view.reportedTun, true);
    for (const invalid of [
        { status: 500, data: { tun: { enable: true } } },
        { status: 200, data: { tun: { enable: "false" } } },
        { status: 200, data: {} }
    ]) {
        response = invalid;
        await controller.refreshTunStatus();
        assert.equal(view.reportedTun, null);
    }
    response = Promise.reject(new Error("unavailable"));
    await controller.refreshTunStatus();
    assert.equal(view.reportedTun, null);
    for (const invalidate of [
        () => (view.tunReportTarget = {}),
        () => (view.clashPath = "new-home"),
        () => (view.settings.proxyCore = "mihomo"),
        () => (view.homeState.coreRunRevision = 2),
        () => controller.retire()
    ]) {
        let release;
        response = new Promise((resolve) => {
            release = resolve;
        });
        const old = controller.refreshTunStatus();
        invalidate();
        release({ status: 200, data: { tun: { enable: true } } });
        await old;
        assert.equal(view.reportedTun, null);
    }
    controller.resume();
    let release;
    response = new Promise((resolve) => {
        release = resolve;
    });
    const earlier = controller.setupComponent();
    response = { status: 200, data: { tun: { enable: false } } };
    await controller.refreshTunStatus();
    release({ status: 200, data: { tun: { enable: true } } });
    await earlier;
    assert.equal(view.reportedTun, false);
});
test("General configuration snapshots cannot overwrite a new root or a resumed route", async () => {
    for (const change of ["home", "route"]) {
        const replies = [],
            f = fixture({ getConfig: () => new Promise((resolve) => replies.push(resolve)) });
        const old = f.controller.setupComponent();
        if (change === "home") f.view.clashPath = "new-home";
        else {
            f.controller.retire();
            f.controller.resume();
        }
        const current = f.controller.setupComponent();
        replies[1]({ status: 200, data: { "mixed-port": 7892 } });
        await current;
        replies[0]({ status: 200, data: { "mixed-port": 7891 } });
        await old;
        assert.equal(f.view.port, 7892, change);
        assert.equal(f.view.geoipUpdateTime, "formatted");
    }
});
test("returning to cached General keeps all three settled indicators during revalidation", async () => {
    const { controller, dependencies, view } = fixture();
    dependencies.platform.isWindows = () => true;
    const refresh = () =>
        Promise.all([
            controller.refreshServiceStatus(),
            controller.refreshTapStatus(),
            controller.refreshFirewallStatus()
        ]);
    await refresh();
    controller.retire();
    controller.resume();
    const checking = refresh();
    assert.equal(view.serviceChecking, false);
    assert.equal(view.tapChecking, false);
    assert.equal(view.firewallChecking, false);
    await checking;
});

test("an obsolete firewall root and retired native status queries cannot publish into General", async () => {
    let complete;
    const f = fixture();
    f.dependencies.platform.isWindows = () => true;
    f.dependencies.firewall.status = () =>
        new Promise((resolve) => {
            complete = resolve;
        });
    const old = f.controller.refreshFirewallStatus();
    f.view.filesPath = "replacement-files";
    complete(true);
    await old;
    assert.deepEqual(f.firewall, []);
    f.dependencies.getTapInstalled = () =>
        new Promise((resolve) => {
            complete = resolve;
        });
    const pending = f.controller.refreshTapStatus();
    f.controller.retire();
    complete(true);
    await pending;
    assert.equal(f.view.tapInstalled, undefined);
});
test("General waits for the settled managed core and ends loading on inconclusive native checks", async () => {
    const f = fixture();
    f.dependencies.platform.isWindows = () => true;
    f.view.homeState.coreRestorePending = true;
    f.dependencies.service.inspect = async () => ({ installed: true });
    f.dependencies.service.coreState = async () => ({ managed: !f.view.homeState.coreRestorePending });
    await f.controller.refreshServiceStatus();
    assert.equal(f.view.serviceDetails, undefined);
    f.view.homeState.coreRestorePending = false;
    const service = f.controller.refreshServiceStatus();
    assert.equal(f.view.serviceChecking, true);
    await service;
    assert.equal(f.view.serviceChecking, false);
    assert.equal(f.view.serviceDetails.managed, true);
    f.dependencies.getTapInstalled = async () => null;
    const tap = f.controller.refreshTapStatus();
    const firewall = f.controller.refreshFirewallStatus();
    assert.equal(f.view.tapChecking, true);
    assert.equal(f.view.firewallChecking, true);
    await Promise.all([tap, firewall]);
    assert.equal(f.view.tapChecking, false);
    assert.equal(f.view.firewallChecking, false);
    assert.equal(f.view.tapInstalled, undefined);
});

test("General status diagnostics expose only a fixed code", async () => {
    const f = fixture({
        getConfig: async () => {
            throw Error("private request diagnostic");
        }
    });
    await f.controller.setupComponent();
    assert.deepEqual(f.failures, ["CFW_GENERAL_STATUS_UNAVAILABLE"]);
});
test("service mutation admission does not depend on a delayed UI busy publication", async () => {
    let complete, entered;
    const gate = new Promise((resolve) => {
            complete = resolve;
        }),
        started = new Promise((resolve) => {
            entered = resolve;
        });
    const changes = [];
    let installed = 0;
    const owner = new GeneralServiceController(
        {
            homeState: { proxyBusy: false },
            homeOperations: { setServiceOperation: (value) => changes.push(value) },
            devMode: true,
            $nextTick: async () => {},
            reloadElectron: async () => assert.fail("development does not relaunch")
        },
        {
            install: async () => {
                installed++;
                entered();
                await gate;
            }
        }
    );
    const first = owner.apply("install");
    await started;
    assert.equal(await owner.apply("install"), false);
    complete();
    assert.equal(await first, true);
    assert.equal(installed, 1);
    assert.deepEqual(changes, ["applying", ""]);
});

test("retiring General during the first service probe does not start later native reads", async () => {
    let complete,
        inspected = 0;
    const f = fixture();
    f.dependencies.service.needUpdate = () =>
        new Promise((resolve) => {
            complete = resolve;
        });
    f.dependencies.service.inspect = async () => {
        inspected++;
        return {};
    };
    const pending = f.controller.refreshServiceStatus();
    f.controller.retire();
    complete(false);
    await pending;
    assert.equal(inspected, 0);
});
