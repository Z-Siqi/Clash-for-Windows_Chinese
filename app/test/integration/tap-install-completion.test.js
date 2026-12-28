"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const yaml = require("../../main/node_modules/yaml");
const {
    refreshProfile,
    refreshTapAfterSetup,
    invalidateProfileRefresh
} = require("../../main/src/renderer/entry/refresh-profile");
const { ensureMixinDefaults, DEFAULT_YAML_MIXIN } = require("../../main/src/renderer/features/mixin/mixin-runtime");
const { DEFAULT_YAML_MIXIN: DEFAULT_MIXIN } = require("../../main/src/shared/core/config/mixin-defaults");

function fixture(settings = { legacyTapMode: "enabled" }) {
    const calls = [];
    const vm = {
        settings,
        profiles: { index: 0, files: [{ time: "test.yaml" }] },
        profilesPath: "virtual",
        confData: {},
        isTunEnable: false,
        isMixinEnable: false,
        clashStatus: "connected",
        menuItems: [],
        clashApi: {
            putConfig: async () => {
                calls.push("put-config");
                return { status: 204 };
            }
        },
        setCurrentProfilePayload({ payload }) {
            this.currentProfilePayload = payload;
        },
        setMenuItems() {},
        resetDNS() {},
        killSpawned: async () => calls.push("stop-tap"),
        spawnTun2socks: async () => {
            calls.push("start-tap");
            vm.tun2socks = { pid: 42 };
        }
    };
    const dependencies = {
        yaml,
        platform: "win32",
        messages: {},
        hash: () => "fixture",
        readProfileSource: async () => {
            calls.push("read-profile");
            return "interface-name: Ethernet\ndns: {enable: true, listen: ':53'}\nproxy-providers: {remote: {type: http, url: 'http://127.0.0.1/provider'}}\nrules: ['MATCH,DIRECT']";
        },
        profileNetworkEffects: { hasTap: async () => false }
    };
    return { vm, dependencies, calls };
}

test("TAP install reconciles the accepted policy without rerunning profile parsing, JS or Provider reloads", async () => {
    const { vm, dependencies, calls } = fixture();
    assert.equal((await refreshProfile(vm, dependencies)).success, true);
    calls.length = 0;
    assert.equal((await refreshTapAfterSetup(vm, { connectedStatus: "connected" }, true)).success, true);
    assert.deepEqual(calls, ["stop-tap", "read-profile", "start-tap"]);
    calls.length = 0;
    await refreshTapAfterSetup(vm, { connectedStatus: "connected" }, false);
    assert.deepEqual(calls, ["stop-tap"]);
});

test("after asynchronous driver observation a stale session must not start another TAP", async () => {
    for (const reason of ["page", "api", "directory", "core", "refresh", "home"]) {
        const { vm, dependencies, calls } = fixture();
        assert.equal((await refreshProfile(vm, dependencies)).success, true);
        calls.length = 0;
        let current = true;
        const result = await refreshTapAfterSetup(vm, {
            connectedStatus: "connected",
            current: () => current,
            hasTap: async () => {
                if (reason === "page") current = false;
                if (reason === "api") vm.clashApi = {};
                if (reason === "directory") vm.profilesPath = "changed";
                if (reason === "core") vm.coreRunRevision = 1;
                if (reason === "refresh") vm.profileApplyRevision = 1;
                if (reason === "home") vm.stopping = true;
                return true;
            }
        });
        assert.equal(result.success, false, reason);
        assert.equal(result.superseded, true, reason);
        assert.deepEqual(calls, ["stop-tap"], reason);
    }
});

test("a delayed policy read cannot replace a newer TAP handle or bypass changed tunnel preferences", async () => {
    for (const reason of ["handle", "tun", "mixin", "mode", "multicast", "current"]) {
        const { vm, dependencies, calls } = fixture();
        const read = dependencies.readProfileSource;
        let first = true,
            replacement;
        dependencies.readProfileSource = async () => {
            if (!first) {
                if (reason === "handle") {
                    await vm.spawnTun2socks();
                    replacement = vm.tun2socks;
                }
                if (reason === "tun") vm.isTunEnable = true;
                if (reason === "mixin") vm.isMixinEnable = true;
                if (reason === "mode") vm.settings.legacyTapMode = "disabled";
                if (reason === "multicast") vm.settings.tapAllowMulticast = true;
            }
            first = false;
            return read();
        };
        assert.equal((await refreshProfile(vm, dependencies)).success, true);
        calls.length = 0;
        const result = await refreshTapAfterSetup(vm, { connectedStatus: "connected" }, true);
        assert.equal(result.success, reason === "current", reason);
        assert.equal(calls.filter((action) => action === "stop-tap").length, 1, reason);
        assert.equal(
            calls.filter((action) => action === "start-tap").length,
            Number(reason === "handle" || reason === "current"),
            reason
        );
        if (replacement) assert.equal(vm.tun2socks, replacement);
    }
});

test("first Mixin enable persists the editor's DNS example and TAP installation preserves it", async () => {
    const { vm, dependencies, calls } = fixture({ legacyTapMode: "mixin" });
    assert.equal(DEFAULT_YAML_MIXIN, DEFAULT_MIXIN);
    ensureMixinDefaults(vm.settings);
    vm.isMixinEnable = true;
    assert.equal((await refreshProfile(vm, dependencies)).success, true);
    assert.equal(vm.currentProfilePayload.dns["enhanced-mode"], "fake-ip");
    calls.length = 0;
    assert.equal((await refreshTapAfterSetup(vm, { connectedStatus: "connected" }, true)).success, true);
    assert.deepEqual(calls, ["stop-tap", "read-profile", "start-tap"]);
    assert.equal(vm.settings.mixinText, DEFAULT_MIXIN);
});

test("installation never grants TAP permission to subscriptions and does not start TAP during core restart", async () => {
    for (const mode of ["disabled", "mixin"]) {
        const { vm, dependencies, calls } = fixture({ legacyTapMode: mode });
        await refreshProfile(vm, dependencies);
        calls.length = 0;
        await refreshTapAfterSetup(vm, { connectedStatus: "connected" }, true);
        assert.deepEqual(calls, ["stop-tap"]);
    }
    const { vm, dependencies, calls } = fixture();
    await refreshProfile(vm, dependencies);
    calls.length = 0;
    vm.clashStatus = "disconnected";
    await refreshTapAfterSetup(vm, { connectedStatus: "connected" }, true);
    assert.deepEqual(calls, ["stop-tap"]);
});

test("cancelled elevation restores an installed adapter using the accepted policy, while changed policy cannot start it", async () => {
    const { vm, dependencies, calls } = fixture();
    await refreshProfile(vm, dependencies);
    calls.length = 0;
    await refreshTapAfterSetup(vm, { connectedStatus: "connected", hasTap: async () => true }, undefined);
    assert.deepEqual(calls, ["stop-tap", "read-profile", "start-tap"]);
    calls.length = 0;
    vm.settings.legacyTapMode = "disabled";
    assert.equal((await refreshTapAfterSetup(vm, { connectedStatus: "connected" }, true)).success, false);
    assert.deepEqual(calls, ["stop-tap"]);
});

test("an unknown post-setup TAP observation reports uncertainty instead of claiming the policy was restored", async () => {
    const { vm, dependencies, calls } = fixture();
    await refreshProfile(vm, dependencies);
    calls.length = 0;
    const result = await refreshTapAfterSetup(
        vm,
        {
            connectedStatus: "connected",
            hasTap: async () => null,
            getLanguage: () => ({ tapStatusUnknown: () => "TAP status unavailable" })
        },
        undefined
    );
    assert.deepEqual(result, { success: false, message: "TAP status unavailable" });
    assert.deepEqual(calls, ["stop-tap"]);
});

test("eligible profiles keep the running TAP and skip PUT when the adapter cannot be verified", async () => {
    const { vm, dependencies, calls } = fixture();
    dependencies.profileNetworkEffects.hasTap = async () => true;
    assert.equal((await refreshProfile(vm, dependencies)).success, true);
    const active = vm.tun2socks;
    const payload = vm.currentProfilePayload;
    assert.ok(active);
    for (const observed of [null, undefined, "unknown"]) {
        calls.length = 0;
        dependencies.profileNetworkEffects.hasTap = async () => observed;
        const result = await refreshProfile(vm, dependencies);
        assert.equal(result.success, false);
        assert.match(result.message, /TAP/);
        assert.deepEqual(calls, ["read-profile"]);
        assert.equal(vm.tun2socks, active);
        assert.equal(vm.currentProfilePayload, payload);
    }
    calls.length = 0;
    const setup = await refreshTapAfterSetup(vm, { connectedStatus: "connected", hasTap: async () => null });
    assert.equal(setup.success, false);
    assert.match(setup.message, /TAP/);
    assert.deepEqual(calls, []);
    assert.equal(vm.tun2socks, active);
    dependencies.profileNetworkEffects.hasTap = async () => false;
    assert.equal((await refreshProfile(vm, dependencies)).success, true);
    assert.deepEqual(calls, ["read-profile", "put-config", "stop-tap"]);
    assert.equal(vm.tun2socks, null);
});

test("disabled TAP does not enumerate, and retired setup completions cannot report success", async () => {
    const { vm, dependencies, calls } = fixture({ legacyTapMode: "disabled" });
    dependencies.profileNetworkEffects.hasTap = async () => calls.push("enumerate");
    assert.equal((await refreshProfile(vm, dependencies)).success, true);
    assert.deepEqual(calls, ["read-profile", "put-config", "stop-tap"]);
    vm.settings.legacyTapMode = "enabled";
    dependencies.profileNetworkEffects.hasTap = async () => false;
    assert.equal((await refreshProfile(vm, dependencies)).success, true);
    calls.length = 0;
    vm.spawnTun2socks = async () => {
        calls.push("start-tap");
        invalidateProfileRefresh(vm);
    };
    const result = await refreshTapAfterSetup(vm, { connectedStatus: "connected" }, true);
    assert.equal(result.success, false);
    assert.equal(result.superseded, true);
    assert.deepEqual(calls, ["stop-tap", "read-profile", "start-tap"]);
});

test("an uncertain or obsolete PUT cannot lend the previous TAP authority to an unconfirmed payload", async () => {
    for (const scenario of ["timeout", "late-204", "directory", "core"]) {
        const { vm, dependencies, calls } = fixture();
        assert.equal((await refreshProfile(vm, dependencies)).success, true);
        const original = vm.currentProfilePayload;
        vm.clashApi.putConfig = async () => {
            if (scenario === "timeout") throw Error("private transport diagnostics");
            if (scenario === "directory") vm.profilesPath = "changed";
            if (scenario === "core") vm.clashApi = {};
            if (scenario === "late-204") invalidateProfileRefresh(vm);
            return { status: 204 };
        };
        const result = await refreshProfile(vm, dependencies);
        assert.equal(result.success, false);
        if (scenario === "timeout") assert.equal(result.coreState, "unknown");
        else assert.equal(result.superseded, true);
        assert.equal(vm.currentProfilePayload, original);
        calls.length = 0;
        await refreshTapAfterSetup(vm, { connectedStatus: "connected" }, true);
        assert.deepEqual(calls, ["stop-tap"]);
    }
});

test("setup and application cannot clear a replacement process or claim completion after a refused stop", async () => {
    for (const setup of [true, false]) {
        for (const outcome of ["retired", "replaced", "refused"]) {
            const { vm, dependencies } = fixture();
            const old = { pid: 12 },
                replacement = { pid: 13 };
            vm.tun2socks = old;
            vm.killSpawned = async () => {
                if (outcome === "retired") invalidateProfileRefresh(vm);
                if (outcome !== "refused") vm.tun2socks = replacement;
                return outcome === "refused" ? false : null;
            };
            const result = setup
                ? await refreshTapAfterSetup(vm, { connectedStatus: "connected" }, false)
                : await refreshProfile(vm, dependencies);
            assert.equal(result.success, false);
            assert.equal(vm.tun2socks, outcome === "refused" ? old : replacement);
            if (outcome === "retired") assert.equal(result.superseded, true);
            else assert.match(result.message, /TAP could not stop/);
        }
    }
});

test("a stop acknowledged after supersession retires exactly the stopped handle even when the next file is empty", async () => {
    for (const replaced of [false, true]) {
        const { vm, dependencies } = fixture();
        dependencies.profileNetworkEffects.hasTap = async () => true;
        assert.equal((await refreshProfile(vm, dependencies)).success, true);
        const old = vm.tun2socks;
        assert.equal(old.pid, 42);
        let acknowledge, stopped;
        const signal = new Promise((resolve) => {
            stopped = resolve;
        });
        vm.killSpawned = async (handle) => {
            assert.equal(handle, old);
            stopped();
            return new Promise((resolve) => {
                acknowledge = resolve;
            });
        };
        const first = refreshProfile(vm, { ...dependencies, readProfileSource: async () => "{}" });
        await signal;
        const second = refreshProfile(vm, { ...dependencies, readProfileSource: async () => "" });
        const replacement = { pid: old.pid };
        if (replaced) vm.tun2socks = replacement;
        acknowledge(null);
        assert.equal((await first).superseded, true);
        assert.equal((await second).coreState, "not-submitted");
        assert.equal(vm.tun2socks, replaced ? replacement : null);
    }
});

test("the Home TAP adapter propagates an absent process and never publishes a stale start", async () => {
    const { createCoreMethods } = require("../../main/src/renderer/features/home/core-methods");
    const { spawnTun2socks } = createCoreMethods({});
    for (const retired of [false, true]) {
        const replacement = { pid: 32 };
        let current = true;
        const vm = {
            settings: {},
            tun2socks: null,
            createTunRuntime: () => ({
                spawnTun2socks: async () => {
                    if (retired) {
                        vm.tun2socks = replacement;
                        current = false;
                        return { pid: 21 };
                    }
                    return null;
                }
            })
        };
        assert.equal(await spawnTun2socks.call(vm, { isCurrent: () => current }), false);
        assert.equal(vm.tun2socks, retired ? replacement : null);
    }
});

test("a replaced TAP handle cancels only the obsolete start ticket, even when the request itself remains current", async () => {
    const { createCoreMethods } = require("../../main/src/renderer/features/home/core-methods");
    const { createTunClient } = require("../../main/src/renderer/core/native/tun-client");
    const { spawnTun2socks } = createCoreMethods({});
    for (const response of [{ pid: 21 }, null]) {
        const calls = [];
        const replacement = { pid: 32 };
        const vm = { settings: {}, tun2socks: { pid: 10 } };
        const client = createTunClient({
            getTapInfo: () => ({}),
            tun: {
                start: async (_port, _info, id) => {
                    calls.push(["start", id]);
                    vm.tun2socks = replacement;
                    return response;
                },
                cancel: async (id) => calls.push(["cancel", id]),
                stop: async () => calls.push(["global-stop"])
            }
        });
        vm.createTunRuntime = () => client;
        assert.equal(await spawnTun2socks.call(vm, { isCurrent: () => true }), false);
        assert.equal(vm.tun2socks, replacement);
        assert.match(calls[0][1], /^\d+-\d+$/);
        assert.deepEqual(calls, [
            ["start", calls[0][1]],
            ["cancel", calls[0][1]]
        ]);
    }
});

test("retiring a TAP start cannot trigger a broad compensation stop against a replacement", async () => {
    const { vm, dependencies, calls } = fixture();
    const { createCoreMethods } = require("../../main/src/renderer/features/home/core-methods");
    const { createTunClient } = require("../../main/src/renderer/core/native/tun-client");
    assert.equal((await refreshProfile(vm, dependencies)).success, true);
    const replacement = { pid: 35 };
    const client = createTunClient({
        getTapInfo: () => ({}),
        tun: {
            start: async () => {
                vm.tun2socks = replacement;
                return { pid: 24 };
            },
            cancel: async () => calls.push("retire-ticket"),
            stop: async () => calls.push("global-stop")
        }
    });
    Object.assign(vm, createCoreMethods({ createTunRuntime: () => client }));
    calls.length = 0;
    dependencies.profileNetworkEffects.hasTap = async () => true;
    const result = await refreshProfile(vm, dependencies);
    assert.equal(result.superseded, true);
    assert.equal(result.success, false);
    assert.equal(vm.tun2socks, replacement);
    assert.deepEqual(calls, ["read-profile", "put-config", "retire-ticket"]);
});
