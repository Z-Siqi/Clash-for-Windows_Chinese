"use strict";

const { mountView } = require("../fixtures/mount-view");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const yaml = require("../../main/node_modules/yaml");
const Vue = require("vue");
const { refreshProfile } = require("../../main/src/renderer/entry/refresh-profile");
const { createRendererCapabilities } = require("../../main/src/renderer/entry/capabilities");
const { renderConnectionDisconnectSettings } = require("../../main/src/renderer/features/connections/settings-view");

function fixture() {
    const events = [];
    const control = { status: 204, source: "proxies: []" };
    const vm = {
        profiles: { index: 0, files: [{ time: "test.yaml" }] },
        profilesPath: "/temporary",
        settings: { legacyTapMode: "enabled" },
        confData: {},
        menuItems: [],
        tunSettings: {},
        clashApi: {
            isReady: () => true,
            async getConnections() {
                events.push("snapshot");
                return {
                    status: 200,
                    data: {
                        connections: [
                            { id: "tun", metadata: { type: "Tun" } },
                            { id: "http", metadata: { type: "HTTP" } },
                            { id: "socks", metadata: { type: "Socks5" } },
                            { id: "unknown" }
                        ]
                    }
                };
            },
            async closeConnection(id) {
                events.push(`close:${id}`);
                return { status: 204 };
            },
            async putConfig() {
                events.push("apply");
                return { status: control.status };
            }
        },
        setCurrentProfilePayload() {},
        setMenuItems() {},
        resetDNS() {},
        killSpawned() {},
        detectInterfaceName() {
            this.finalInterfaceName = "test";
        },
        spawnTun2socks() {
            this.tun2socks = {};
        }
    };
    const deps = {
        platform: "win32",
        readProfileSource: async () => control.source,
        path,
        yaml,
        profileNetworkEffects: { hasTap: async () => true, renewDhcp() {} },
        setDns() {},
        getPort() {},
        messages: {}
    };
    return { vm, events, control, deps, refresh: () => refreshProfile(vm, deps) };
}

test("Disconnect settings: TUN refresh closes only after successful disable, retries failures, ignores duplicate refresh", async () => {
    const f = fixture();
    f.vm.isTunEnable = true;
    assert.equal((await f.refresh()).success, true);
    assert.deepEqual(f.events, ["apply"]);
    f.events.length = 0;
    f.vm.isTunEnable = false;
    f.control.status = 400;
    assert.equal((await f.refresh()).success, false);
    assert.deepEqual(f.events, ["snapshot", "apply"]);
    f.events.length = 0;
    f.control.status = 204;
    const results = await Promise.all([f.refresh(), f.refresh()]);
    assert.equal(results[0].superseded, true);
    assert.equal(results[1].success, true);
    assert.deepEqual(f.events, ["snapshot", "apply", "close:tun"]);
});

test("Disconnect settings: Mixin needs an effective TUN/TAP shutdown; opt-out and retained tunnels are respected", async () => {
    for (const kind of ["tun", "tap", "rules", "retained", "optout"]) {
        const f = fixture();
        f.vm.isMixinEnable = true;
        f.vm.settings.mixinText =
            kind === "tap"
                ? "mixin:\n  dns:\n    enable: true\n    listen: 0.0.0.0:53"
                : kind === "rules"
                  ? "mixin:\n  rules: []"
                  : "mixin:\n  tun:\n    enable: true\n    auto-detect-interface: true";
        if (kind === "retained") f.control.source = "tun:\n  enable: true\n  auto-detect-interface: true";
        if (kind === "optout") f.vm.settings.connProxyDisconnect = false;
        assert.equal((await f.refresh()).success, true, kind);
        f.events.length = 0;
        f.vm.isMixinEnable = false;
        assert.equal((await f.refresh()).success, true, kind);
        assert.equal(f.events.includes("close:tun"), ["tun", "tap"].includes(kind), kind);
        assert.equal(f.events.includes("close:socks"), kind === "tap", kind);
        assert.equal(f.events.includes("close:http"), false, kind);
        if (["rules", "optout"].includes(kind)) assert.deepEqual(f.events, ["apply"]);
    }
});

test("Disconnect settings: System Proxy entry snapshots before OS operation and cleans up only a successful on-to-off transition", async () => {
    for (const scenario of ["disable", "failure", "enable", "already-off", "optout"]) {
        const f = fixture(),
            app = { config: { globalProperties: {} } };
        const enabled = scenario === "enable";
        if (scenario === "optout") f.vm.settings.connProxyDisconnect = false;
        const proxyOptions = {
            platform: "win32",
            path,
            status: {},
            modifyState: {},
            logger: { info() {}, error() {} },
            parseBypass: () => ({ bypass: [] }),
            childProcess: {
                execFile(_file, _args, _options, callback) {
                    f.events.push("os");
                    queueMicrotask(() => callback(scenario === "failure" ? Error("fixture native failure") : null, ""));
                }
            }
        };
        createRendererCapabilities({
            ...proxyOptions,
            systemProxy:
                require("../../main/src/shared/features/network/system-proxy-runtime").createSystemProxyRuntime({
                    ...proxyOptions,
                    filesPath: "/packaged",
                    clashPath: "/temporary"
                })
        }).install(app, {
            store: {
                state: {
                    app: {
                        settings: f.vm.settings,
                        isSystemProxyOn: scenario !== "already-off",
                        clashPath: "/temporary"
                    }
                },
                getters: { filesPath: "/packaged", mixedPort: 7890, clashApi: f.vm.clashApi },
                commit() {}
            }
        });
        assert.equal(await app.config.globalProperties.$setSystemProxy(enabled), scenario !== "failure");
        assert.deepEqual(
            f.events,
            scenario === "disable"
                ? ["snapshot", "os", "close:http"]
                : scenario === "failure"
                  ? ["snapshot", "os"]
                  : ["os"]
        );
    }
});

test("Disconnect settings: disabling TUN preserves System Proxy, and TAP ambiguity preserves SOCKS", async () => {
    for (const mode of ["tun", "tap"]) {
        const f = fixture();
        f.vm.isSystemProxyOn = true;
        if (mode === "tun") f.vm.isTunEnable = true;
        else f.control.source = "dns:\n  enable: true\n  listen: :53";
        assert.equal((await f.refresh()).success, true);
        f.events.length = 0;
        if (mode === "tun") f.vm.isTunEnable = false;
        else f.vm.settings.legacyTapMode = "disabled";
        assert.equal((await f.refresh()).success, true);
        assert.equal(f.events.includes("close:http"), false);
        assert.equal(f.events.includes("close:socks"), false);
        assert.equal(f.events.includes("close:unknown"), false);
        assert.equal(f.events.includes("close:tun"), true);
    }
});

test("restricting enabled TAP to local Mixin stops subscription-owned TAP and cleans only existing tunnel connections", async () => {
    for (const success of [true, false]) {
        const f = fixture();
        f.control.source = "dns:\n  enable: true\n  listen: :53";
        assert.equal((await f.refresh()).success, true);
        assert.ok(f.vm.tun2socks);
        f.events.length = 0;
        f.control.status = success ? 204 : 400;
        f.vm.settings.legacyTapMode = "mixin";
        assert.equal((await f.refresh()).success, success);
        assert.equal(f.events.includes("close:tun"), success);
        assert.equal(f.events.includes("close:socks"), success);
        assert.equal(f.events.includes("close:http"), false);
        assert.equal(!!f.vm.tun2socks, !success);
    }
});

test("Disconnect settings: real Vue renders independent switches and persists model callbacks", () => {
    const labels = Object.fromEntries(
        [
            "breakWhenModeChange",
            "breakWhenModeChangeDescribe",
            "breakWhenProxyDisabled",
            "breakWhenProxyDisabledScopedDescribe"
        ].map((key) => [key, () => key])
    );
    const SwitchView = require("../../main/src/renderer/features/renderer-ui/components/toggle").createToggle();
    const info = {
        render() {
            return Vue.h("span", this.$slots.default?.());
        }
    };
    const wrapper = mountView({
        data: () => ({ settings: { connMode: false, connProxyDisconnect: true } }),
        render() {
            return Vue.h(
                "div",
                renderConnectionDisconnectSettings({
                    labels,
                    Info: info,
                    renderSwitch: (key) =>
                        Vue.h(SwitchView, {
                            on: this.settings[key],
                            onChange: (value) => {
                                this.settings[key] = value;
                            }
                        })
                })
            );
        }
    });
    const vm = wrapper.vm,
        switches = wrapper.findAllComponents(SwitchView);
    assert.equal(switches.length, 2);
    assert.equal(switches[1].props("on"), true);
    switches[1].element.click();
    assert.equal(vm.settings.connProxyDisconnect, false);
    assert.equal(vm.settings.connMode, false);
});

test("two views sharing a client keep independent accepted tunnel state and cleanup eligibility", async () => {
    const { vm, deps, events } = fixture();
    const other = { ...vm, settings: { ...vm.settings } };
    const active = [];
    vm.setCurrentProfilePayload = ({ payload }) => active.push(payload.tun?.enable === true);
    assert.equal(other.clashApi, vm.clashApi);
    vm.isTunEnable = true;
    assert.equal((await refreshProfile(vm, deps)).success, true);
    assert.deepEqual(active, [true]);
    assert.equal((await refreshProfile(other, deps)).success, true);
    assert.deepEqual(events, ["apply", "apply"]);
    vm.isTunEnable = false;
    assert.equal((await refreshProfile(vm, deps)).success, true);
    assert.deepEqual(active, [true, false]);
    assert.deepEqual(events, ["apply", "apply", "snapshot", "apply", "close:tun"]);
});

test("profile application uses the live view for TUN generation and snapshots before disabling", async () => {
    const { ProfileRefreshSession } = require("../../main/src/renderer/features/profiles/profile-application-session");
    const { vm, deps, control, events } = fixture();
    const session = new ProfileRefreshSession(vm, {
        buildTunConfig(settings, platform, core) {
            assert.equal(settings, vm.tunSettings);
            assert.equal(platform, "win32");
            assert.equal(core, "clash");
            events.push("build");
            return { tun: { enable: true, "auto-detect-interface": true } };
        },
        async prepareDisconnectCleanup({ api, settings, disconnecting, scope }) {
            assert.equal(api, vm.clashApi);
            assert.equal(settings, vm.settings);
            assert.equal(scope, "tunnel");
            if (disconnecting) events.push("snapshot");
            return async (disabled) => {
                if (disabled && disconnecting) events.push("close");
            };
        }
    });
    vm.tunSettings = { stackType: 1 };
    vm.settings = { proxyCore: "clash" };
    vm.isTunEnable = true;
    assert.equal((await session.refresh(deps)).success, true);
    assert.deepEqual(events, ["build", "apply"]);
    vm.isTunEnable = false;
    control.status = 400;
    assert.equal((await session.refresh(deps)).success, false);
    assert.deepEqual(events, ["build", "apply", "snapshot", "apply"]);
    control.status = 204;
    assert.equal((await session.refresh(deps)).success, true);
    assert.deepEqual(events, ["build", "apply", "snapshot", "apply", "snapshot", "apply", "close"]);
});
