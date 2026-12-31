"use strict";

const { homeProvider } = require("../fixtures/home-workflow");

const test = require("node:test");
const assert = require("node:assert/strict");
const { mountState, Vue } = require("../fixtures/vue-state");
const Vuex = require("vuex");
const yaml = require("../../main/node_modules/yaml");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const { createGeneralPage } = require("../../main/src/renderer/features/clash-core/general-page");
const { buildTunConfig } = require("../../main/src/renderer/features/tun/build-tun-config");
const { createProfileApplication } = require("../../main/src/renderer/features/profiles/profile-application");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");

function view(saved, core = "mihomo", language = 1, owner) {
    const writes = [],
        confirmations = [],
        state = { settings: { proxyCore: core }, tunSettings: saved };
    const store = Vuex.createStore({
        state: { app: state },
        mutations: {
            SET_TUN_SETTINGS(app, { settings }) {
                app.app.tunSettings = settings;
                writes.push(settings);
            }
        }
    });
    const component = createGeneralPage({
        defineComponent,
        Vuex,
        getLanguage: () => createTranslator(language),
        components: {},
        platform: { isWindows: () => false, isMacOS: () => false },
        electron: { shell: {} },
        yaml,
        utilities: { buildTunConfig: (settings, selected) => buildTunConfig(settings, "linux", selected) }
    }).components.TunSettingsView;
    let closes = 0;
    const { vm, unmount } = mountState(
        { ...component, computed: { ...component.computed, isLinux: () => true } },
        {
            store,
            provide: homeProvider(owner),
            props: { onClose: () => closes++ },
            globals: {
                $select: async (options) => {
                    confirmations.push(options);
                    return [0];
                }
            }
        }
    );
    return {
        vm,
        unmount,
        store,
        writes,
        confirmations,
        get closes() {
            return closes;
        }
    };
}

test("Linux core-aware TUN config never migrates old ignored Auto Redir choices into Mihomo activation", () => {
    const legacy = { isAutoRedir: true, isAutoRedirAutoRoute: false };
    for (const core of [undefined, "mihomo"]) {
        const pending = buildTunConfig(legacy, "linux", core);
        assert.equal(Object.hasOwn(pending, "auto-redir"), false);
        assert.equal(Object.hasOwn(pending.tun, "auto-redirect"), false);
        for (const enabled of [true, false]) {
            const explicit = buildTunConfig({ ...legacy, mihomoAutoRedirect: enabled }, "linux", core);
            assert.equal(explicit.tun["auto-redirect"], enabled);
            assert.equal(explicit.tun["auto-route"], true);
        }
    }
    const clash = buildTunConfig({ ...legacy, mihomoAutoRedirect: true }, "linux", "clash");
    assert.deepEqual(clash["auto-redir"], { enable: true, "auto-route": false });
    assert.equal(Object.hasOwn(clash.tun, "auto-redirect"), false);
    for (const platform of ["darwin", "win32"])
        assert.equal(Object.hasOwn(buildTunConfig({ mihomoAutoRedirect: true }, platform).tun, "auto-redirect"), false);
});

test("Mihomo-only interface, MTU, cache and dual stack ranges are optional and validated before save", async (t) => {
    const h = view({});
    const vm = h.vm;
    t.after(h.unmount);
    for (const [key, invalid] of [
        ["mtu", "-1"],
        ["mtu", "12.5"],
        ["mtu", "65536"],
        ["device", " "],
        ["cacheMaxSize", "0"],
        ["cacheMaxSize", "1e5"],
        ["fakeIpRange", "192.0.2.1/30"],
        ["fakeIpRange6", "fd00::/126"],
        ["fakeIpRange6", "192.0.2.1/16"]
    ]) {
        vm.setModernField(key, invalid);
        assert.equal(await vm.handleSave(), false, key);
        vm.setModernField(key, "");
    }
    vm.setModernField("excludeInterface", ["eth0"]);
    vm.setModernField("includeInterface", ["eth1"]);
    assert.equal(await vm.handleSave(), false);
    vm.setModernField("includeInterface", []);
    for (const [key, value] of Object.entries({
        mtu: "1400",
        device: "tun-x",
        cacheAlgorithm: "arc",
        cacheMaxSize: "512",
        fakeIpRange: "198.18.0.1/16",
        fakeIpRange6: "fd00::/64"
    }))
        vm.setModernField(key, value);
    assert.equal(await vm.handleSave(), true);
    const settings = JSON.parse(JSON.stringify(h.writes[0]));
    const { tun, dns } = buildTunConfig(settings, "win32", "mihomo");
    assert.equal(tun.mtu, 1400);
    assert.equal(tun.device, "tun-x");
    assert.deepEqual(tun["exclude-interface"], ["eth0"]);
    assert.equal(dns["cache-algorithm"], "arc");
    assert.equal(dns["cache-max-size"], 512);
    assert.equal(dns["fake-ip-range"], "198.18.0.1/16");
    assert.equal(dns["fake-ip-range6"], "fd00::/64");
    const old = buildTunConfig(settings, "win32", "clash");
    for (const key of ["mtu", "device", "exclude-interface"]) assert.equal(Object.hasOwn(old.tun, key), false);
    for (const key of ["cache-algorithm", "cache-max-size", "fake-ip-range", "fake-ip-range6"])
        assert.equal(Object.hasOwn(old.dns, key), false);
    settings.mihomoTun.redirHost = true;
    assert.equal(buildTunConfig(settings, "win32", "mihomo").dns["fake-ip-range"], undefined);
});

test("Mihomo TUN settings validate route and DNS choices without contaminating the legacy core", async () => {
    const h = view({ stackType: 1, fakeIPFilters: ["*.lan"] });
    const vm = h.vm;
    assert.equal(vm.stackIndex, 1);
    assert.deepEqual(vm.stackChoices, ["gvisor", "system", "mixed", "mips"]);
    vm.setStack(2);
    vm.setModernField("routeAddress", ["192.168.2.0/33"]);
    assert.equal(await vm.handleSave(), false);
    assert.match(vm.tunError, /CIDR/);
    vm.setModernField("routeAddress", ["10.0.0.0/8", "2001:db8::/32"]);
    vm.setModernField("routeExcludeAddress", ["10.0.0.0/24"]);
    vm.setModernField("strictRoute", true);
    vm.setModernField("respectRules", true);
    assert.equal(await vm.handleSave(), false);
    assert.match(vm.tunError, /proxy-server-nameserver/);
    vm.setModernField("proxyServerNameserver", ["127.0.0.1"]);
    vm.setModernField("directNameserver", ["127.0.0.2"]);
    vm.setModernField("followPolicy", true);
    vm.setModernField("filterMode", "rule");
    assert.equal(await vm.handleSave(), false);
    vm.setModernField("filterRules", ["DOMAIN-SUFFIX,lan,real-ip", "MATCH,fake-ip"]);
    vm.setModernField("autoRoute", false);
    vm.autoRedirEnabled = true;
    assert.equal(await vm.handleSave(), false);
    assert.equal(h.confirmations.length, 0);
    vm.autoRedirEnabled = false;
    assert.equal(await vm.handleSave(), true);
    const saved = JSON.parse(JSON.stringify(h.writes[0]));
    const { tun, dns } = buildTunConfig(saved, "linux", "mihomo");
    assert.equal(tun.stack, "mixed");
    assert.equal(tun["auto-route"], false);
    assert.equal(tun["strict-route"], true);
    assert.deepEqual(tun["route-address"], ["10.0.0.0/8", "2001:db8::/32"]);
    assert.deepEqual(tun["route-exclude-address"], ["10.0.0.0/24"]);
    assert.equal(dns["respect-rules"], true);
    assert.deepEqual(dns["proxy-server-nameserver"], ["127.0.0.1"]);
    assert.deepEqual(dns["direct-nameserver"], ["127.0.0.2"]);
    assert.equal(dns["direct-nameserver-follow-policy"], true);
    assert.equal(dns["fake-ip-filter-mode"], "rule");
    assert.deepEqual(dns["fake-ip-filter"], ["DOMAIN-SUFFIX,lan,real-ip", "MATCH,fake-ip"]);
    const old = buildTunConfig(saved, "linux", "clash");
    assert.equal(old.tun.stack, "system");
    assert.equal(old.tun["auto-route"], true);
    assert.equal(old.tun["route-address"], undefined);
    assert.equal(old.dns["proxy-server-nameserver"], undefined);
    assert.deepEqual(old.dns["fake-ip-filter"], ["*.lan"]);
    h.store.state.app.settings.proxyCore = "clash";
    assert.deepEqual(vm.stackChoices, ["gvisor", "system"]);
    vm.handleReset();
    h.store.state.app.settings.proxyCore = "mihomo";
    assert.equal(vm.stackIndex, 2);
    vm.setStack(3);
    vm.setModernField("redirHost", true);
    assert.equal(vm.obj.tun.stack, "mips");
    assert.equal(vm.obj.dns["enhanced-mode"], "redir-host");
    assert.equal(vm.obj.dns["fake-ip-filter"], undefined);
    h.unmount();
});

test("Fake-IP filters follow Mihomo domain grammar and preserve spaces, regex commas and flags", async () => {
    const h = view({});
    h.vm.setModernField("filterMode", "rule");
    for (const filter of [
        "IP-CIDR,10.0.0.0/8,real-ip",
        "DOMAIN,fake-ip",
        "MATCH,DIRECT,real-ip",
        "unknown,x,fake-ip",
        "DOMAIN,x,DIRECT",
        "MATCH,"
    ]) {
        h.vm.setModernField("filterRules", [filter]);
        assert.match(h.vm.tunError, /Fake-IP/, filter);
        assert.equal(await h.vm.handleSave(), false);
    }
    const filters = [
        "DOMAIN-SUFFIX, lan, real-ip",
        "DOMAIN-REGEX,a{1,2},fake-ip",
        "RULE-SET,local,real-ip,no-resolve",
        "MATCH, FAKE-IP"
    ];
    h.vm.setModernField("filterRules", filters);
    assert.equal(h.vm.tunError, "");
    assert.deepEqual([...h.vm.obj.dns["fake-ip-filter"]], filters);
    h.vm.setTunField("nameServers", []);
    assert.match(h.vm.tunError, /nameserver/);
    assert.equal(await h.vm.handleSave(), false);
    h.unmount();
});

test("proxy resolver policies and address sets stay with Mihomo and require active Linux redirection for routing", async () => {
    const h = view({}),
        vm = h.vm;
    const policy = { "test.example": ["127.0.0.1", "127.0.0.2"] };
    vm.setModernField("proxyServerNameserverPolicy", policy);
    assert.match(vm.tunError, /proxy-server-nameserver/);
    vm.setModernField("proxyServerNameserver", ["127.0.0.1"]);
    vm.setModernField("proxyServerNameserverPolicy", { "test.example": [""] });
    assert.equal(await vm.handleSave(), false);
    vm.setModernField("proxyServerNameserverPolicy", policy);
    vm.setModernField("routeAddressSet", ["office"]);
    vm.setModernField("routeExcludeAddressSet", ["lan"]);
    assert.equal(vm.obj.tun["route-address-set"], undefined);
    vm.autoRedirEnabled = true;
    vm.setModernField("routeAddressSet", [""]);
    assert.match(vm.tunError, /route-address-set/);
    vm.setModernField("routeAddressSet", ["office"]);
    assert.equal(await vm.handleSave(), true);
    assert.equal(h.confirmations.length, 1);
    const saved = structuredClone(JSON.parse(JSON.stringify(h.writes[0])));
    const linux = buildTunConfig(saved, "linux", "mihomo");
    assert.deepEqual(linux.dns["proxy-server-nameserver-policy"], policy);
    assert.deepEqual(linux.tun["route-address-set"], ["office"]);
    assert.deepEqual(linux.tun["route-exclude-address-set"], ["lan"]);
    assert.equal(buildTunConfig(saved, "linux", "clash").dns["proxy-server-nameserver-policy"], undefined);
    for (const [platform, core] of [
        ["win32", "mihomo"],
        ["linux", "clash"],
        ["darwin", "mihomo"]
    ]) {
        const { tun } = buildTunConfig(saved, platform, core);
        assert.equal(tun["route-address-set"], undefined);
        assert.equal(tun["route-exclude-address-set"], undefined);
    }
    h.unmount();
});

test("historical Linux Auto Redir is shown disabled for Mihomo and unrelated saves retain Clash choices", async () => {
    const h = view({ isAutoRedir: true, isAutoRedirAutoRoute: true });
    assert.equal(h.vm.autoRedirEnabled, false);
    assert.equal(h.vm.mihomoAutoRedirect, null);
    assert.equal(await h.vm.handleSave(), true);
    assert.equal(h.confirmations.length, 0);
    assert.equal(h.writes[0].isAutoRedir, true);
    assert.equal(h.writes[0].isAutoRedirAutoRoute, true);
    assert.equal(Object.hasOwn(h.vm.obj.tun, "auto-redirect"), false);
    h.unmount();
});

test("Mihomo Auto Redir activation requires confirmation; cancel or dismissal leaves persisted settings intact", async () => {
    for (const outcome of ["confirm", "cancel", "dismiss"]) {
        const h = view({ isAutoRedir: true, isAutoRedirAutoRoute: false });
        h.vm.autoRedirEnabled = true;
        if (outcome === "cancel") h.vm.$select = async () => [1];
        if (outcome === "dismiss")
            h.vm.$select = async () => {
                throw Error("dismissed");
            };
        assert.equal(await h.vm.handleSave(), outcome === "confirm");
        assert.equal(h.writes.length, outcome === "confirm" ? 1 : 0);
        assert.equal(h.closes, outcome === "confirm" ? 1 : 0);
        if (outcome === "confirm") {
            assert.match(h.confirmations[0].message, /VPN/);
            assert.equal(h.writes[0].mihomoAutoRedirect, true);
            assert.equal(h.writes[0].isAutoRedirAutoRoute, false);
            assert.equal(h.vm.obj.tun["auto-route"], true);
            await h.vm.handleSave();
            assert.equal(h.confirmations.length, 1, "confirmed settings are not re-prompted");
        } else assert.equal(h.store.state.app.tunSettings.mihomoAutoRedirect, undefined);
        h.unmount();
    }
});

test("reset preserves the other core's choices and confirmation cannot commit across busy/core changes", async () => {
    const h = view({ isAutoRedir: true, isAutoRedirAutoRoute: true, mihomoAutoRedirect: true });
    h.vm.handleReset();
    assert.equal(h.vm.isAutoRedir, true);
    assert.equal(h.vm.isAutoRedirAutoRoute, true);
    assert.equal(h.vm.mihomoAutoRedirect, null);
    h.store.state.app.settings.proxyCore = "clash";
    h.vm.mihomoAutoRedirect = true;
    h.vm.handleReset();
    assert.equal(h.vm.isAutoRedir, false);
    assert.equal(h.vm.mihomoAutoRedirect, true);
    h.store.state.app.settings.proxyCore = "mihomo";
    h.store.state.app.tunSettings = {};
    h.vm.$select = async () => {
        h.store.state.app.settings.proxyCore = "clash";
        return [0];
    };
    assert.equal(await h.vm.handleSave(), false);
    assert.equal(h.writes.length, 0);
    h.unmount();
});

test("closing a TUN editor or repeated Save while confirmation is pending cannot activate Auto Redir", async () => {
    const h = view({});
    let finish;
    h.vm.autoRedirEnabled = true;
    h.vm.$select = () =>
        new Promise((resolve) => {
            finish = resolve;
        });
    const saving = h.vm.handleSave();
    assert.equal(await h.vm.handleSave(), false);
    h.unmount();
    finish([0]);
    assert.equal(await saving, false);
    assert.equal(h.writes.length, 0);
});

test("a network operation beginning during confirmation leaves Auto Redir settings unsaved", async () => {
    const parent = Vue.reactive({ proxyBusy: false });
    const h = view({}, "mihomo", 1, parent);
    h.vm.autoRedirEnabled = true;
    h.vm.$select = async () => {
        parent.proxyBusy = true;
        return [0];
    };
    assert.equal(await h.vm.handleSave(), false);
    assert.equal(h.writes.length, 0);
    h.unmount();
});

test("final Linux Mihomo configuration rejects unsupported redirect/route combinations before touching the core", async () => {
    for (const language of [0, 1])
        for (const core of ["clash", "mihomo"]) {
            const calls = [],
                labels = createTranslator(language);
            const apply = createProfileApplication({
                platform: "linux",
                yaml,
                getLanguage: () => labels,
                messages: {},
                readProfileSource: async () => "rules: [MATCH,DIRECT]\n",
                effects: { setPayload() {}, setProvidersVisible() {}, resetDns() {}, stopTap() {} },
                clashApi: {
                    putConfig: async (payload) => {
                        calls.push(yaml.parse(payload.payload));
                        return { status: 204 };
                    }
                }
            });
            const settings = {
                proxyCore: core,
                mixinType: 0,
                mixinText: "mixin:\n  tun:\n    enable: true\n    auto-redirect: true\n    auto-route: false\n"
            };
            const result = await apply({
                profiles: { index: 0, files: [{ time: "one.yaml" }] },
                settings,
                mixinEnabled: true
            });
            if (core === "mihomo") {
                assert.equal(result.success, false);
                assert.equal(calls.length, 0);
                assert.ok(result.message.includes(labels.autoRedirectNeedsAutoRoute()));
            } else assert.equal(calls.length, 1);
        }
});
