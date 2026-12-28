"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { HomeNetworkController } = require("../../main/src/renderer/features/home/network-controller");

function pending() {
    let resolve;
    const promise = new Promise((answer) => {
        resolve = answer;
    });
    return { promise, resolve };
}

function fixture() {
    const records = [],
        timers = [];
    const state = {
        busy: false,
        serviceBusy: false,
        dnsChanged: false,
        userDns: null,
        proxyOn: true,
        detectedInterface: "",
        settings: {}
    };
    const dependencies = {
        state: {
            read: () => state,
            matched: (value) => records.push(["ssid", value]),
            mixin: (value) => records.push(["mixin", value]),
            tun: (value) => records.push(["tun", value]),
            proxy: (value) => records.push(["proxy-state", value]),
            interface: (value) => records.push(["interface", value])
        },
        native: {
            interfaces: async () => [],
            detectInterface: async () => "fixture",
            proxy: async (enabled) => {
                records.push(["proxy", enabled]);
                return true;
            },
            dns: async () => {}
        },
        strategy: { parse: () => ({}), defaults: () => ({ mixin: false, tun: false, system: false }) },
        platform: {
            isMac: () => false,
            debounce: (callback) => {
                const action = Object.assign(() => timers.push(callback), {
                    cancel: () => {
                        timers.length = 0;
                    }
                });
                return action;
            }
        },
        reportFailure: (operation) => records.push(["failed", operation])
    };
    return { owner: new HomeNetworkController(dependencies), dependencies, state, records, timers };
}

test("missing SSID strategy restores confirmed defaults without selecting a profile", async () => {
    const item = fixture();
    item.dependencies.native.interfaces = async () => assert.fail("Wi-Fi is not required");
    await item.owner.ssid();
    assert.deepEqual(item.records, [
        ["ssid", ""],
        ["mixin", false],
        ["tun", false],
        ["proxy", false],
        ["proxy-state", false]
    ]);
});

test("late SSID queries retire after teardown or another accepted operation", async () => {
    for (const retire of [
        (item) => item.owner.dispose(),
        (item) => {
            item.state.busy = true;
        }
    ]) {
        const item = fixture(),
            query = pending();
        item.dependencies.strategy.parse = () => ({ fixture: { tun: true } });
        item.dependencies.native.interfaces = () => query.promise;
        const operation = item.owner.ssid();
        retire(item);
        query.resolve([{ SSID: "fixture" }]);
        await operation;
        assert.deepEqual(item.records, [["ssid", ""]]);
    }
});

test("route discovery failure does not abort saved proxy, TUN and Mixin restoration", async () => {
    const item = fixture();
    item.dependencies.native.detectInterface = async () => {
        throw Error("not ready");
    };
    item.dependencies.strategy.defaults = () => ({ tun: true, mixin: true, system: true });
    await item.owner.detectInterface();
    await item.owner.ssid();
    assert.deepEqual(item.records, [
        ["failed", "interface"],
        ["ssid", ""],
        ["mixin", true],
        ["tun", true],
        ["proxy", true],
        ["proxy-state", true]
    ]);
});

test("a stale interface result cannot overwrite a newer detection", async () => {
    const item = fixture(),
        first = pending(),
        second = pending();
    let calls = 0;
    item.dependencies.native.detectInterface = () => (++calls === 1 ? first.promise : second.promise);
    const older = item.owner.detectInterface(),
        newer = item.owner.detectInterface();
    second.resolve("current");
    await newer;
    first.resolve("old");
    await older;
    assert.deepEqual(item.records, [["interface", "current"]]);
});

test("proxy reset debounce belongs to the Home instance and cannot fire after teardown", async () => {
    const item = fixture();
    item.owner.requestProxyReset();
    const queued = item.timers[0];
    item.owner.dispose();
    assert.deepEqual(item.timers, []);
    await queued();
    assert.deepEqual(item.records, []);
});

test("macOS DNS restoration reports false and exceptions, distinguishes no work, and confirms success", async () => {
    for (const result of [true, false, Error("private failure")]) {
        for (const custom of [false, true]) {
            const item = fixture();
            const changes = [];
            item.dependencies.native.dns = async (servers) => {
                changes.push(servers);
                if (result instanceof Error) throw result;
                return result;
            };
            item.state.userDns = ["127.0.0.1"];
            item.state.settings = { isUsingResetDNSServers: custom, resetDNSServers: ["127.0.0.2"] };
            item.state.dnsChanged = true;
            assert.equal(await item.owner.resetDns(), undefined);
            item.dependencies.platform.isMac = () => true;
            item.state.dnsChanged = false;
            assert.equal(await item.owner.resetDns(), undefined);
            assert.deepEqual(changes, []);
            item.state.dnsChanged = true;
            assert.equal(await item.owner.resetDns(), result === true);
            assert.deepEqual(changes, [[custom ? "127.0.0.2" : "127.0.0.1"]]);
            assert.deepEqual(item.records, result === true ? [] : [["failed", "dns"]]);
        }
    }
});
