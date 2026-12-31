"use strict";

const { homeProvider } = require("../fixtures/home-workflow");
const { pageOptions } = require("../fixtures/renderer-pages");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { mountComponent, Vue } = require("../fixtures/vue-dom");
const { mountState } = require("../fixtures/vue-state");
const Vuex = require("vuex");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const { createGeneralPage } = require("../../main/src/renderer/features/clash-core/general-page");
const { assertRendererComposition } = require("../fixtures/assert-renderer-composition");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { buildTunConfig } = require("../../main/src/renderer/features/tun/build-tun-config");
const { createEscCapture } = require("../../main/src/renderer/features/renderer-ui/components/esc-capture");

const labels = new Proxy({}, { get: (_target, key) => () => String(key) });
const EmptyComponent = {
    render() {
        return Vue.h("span", this.$slots.default?.());
    }
};
const Hint = {
    props: { hint: String },
    render() {
        return Vue.h("span", { title: this.hint }, this.$slots.default?.());
    }
};

function createPage(overrides = {}) {
    return createGeneralPage({
        defineComponent,
        Vuex,
        getLanguage: () => labels,
        version: "0.20.39 Opt-3",
        cache: { get: () => false },
        keys: {},
        connectedStatus: "connected",
        components: {
            SelectView: EmptyComponent,
            SwitchView: EmptyComponent,
            SimpleInput: EmptyComponent,
            EscCapture: createEscCapture(),
            InfoIcon: EmptyComponent,
            Hint
        },
        electron: { shell: { openExternal() {} } },
        yaml: { stringify: (value) => JSON.stringify(value) },
        platform: { isWindows: () => false, isMacOS: () => false, isLinux: () => true },
        utilities: {
            buildTunConfig: (value) => JSON.parse(JSON.stringify(value)),
            showMessageBox: async () => ({ response: 0 })
        },
        scheduler: { add: () => 1, stop() {} },
        getNetworkAddresses: async () => ({}),
        ...overrides
    });
}

test("opening and saving TUN settings preserves runtime DNS interception defaults and explicit choices", async () => {
    const component = createPage({ platform: { isWindows: () => true, isMacOS: () => false } }).components
        .TunSettingsView;
    for (const core of ["clash", "mihomo"]) {
        for (const saved of [{}, { dnsHijacks: [] }, { dnsHijacks: ["any:53"] }, { dnsHijacks: ["tcp://any:53"] }]) {
            let persisted;
            const { vm, unmount } = mountState(component, {
                provide: homeProvider(),
                store: Vuex.createStore({
                    state: { app: { tunSettings: saved, settings: { proxyCore: core } } },
                    mutations: {
                        SET_TUN_SETTINGS: (_state, value) => {
                            persisted = value.settings;
                        }
                    }
                })
            });
            assert.deepEqual(Array.from(vm.dnsHijacks), Array.from(saved.dnsHijacks || []));
            assert.equal(await vm.handleSave(), true);
            // Compare persisted JSON values; Vue's observed arrays have a runtime-specific prototype.
            assert.deepEqual(
                JSON.parse(JSON.stringify(buildTunConfig(persisted, "win32", core))),
                JSON.parse(JSON.stringify(buildTunConfig(saved, "win32", core)))
            );
            unmount();
        }
    }
});

test("TUN policy input clicks cannot add an empty value; only the add button commits", () => {
    const component = createPage().components.TunSettingsView.components.EditObject;
    const changes = [];
    const { vm, element, unmount } = mountComponent(component, {
        provide: homeProvider(),
        props: {
            object: {},
            onChanged: (value) => changes.push(value)
        }
    });
    const input = element.querySelector("input");
    const buttons = element.querySelectorAll("button");
    assert.equal(buttons.length, 1);
    assert.equal(buttons[0].type, "button");
    input.click();
    assert.deepEqual(changes, []);
    input.value = "example.test";
    input.dispatchEvent(new Event("input"));
    assert.equal(vm.addKey, "example.test");
    assert.deepEqual(changes, []);
    buttons[0].click();
    assert.deepEqual(changes, [{ "example.test": "" }]);
    unmount();
});

test("a TUN policy row edits resolver arrays separately and leaves other domains untouched", () => {
    const EditObject = createPage().components.TunSettingsView.components.EditObject;
    const changes = [];
    const object = { "example.test": ["127.0.0.1", "127.0.0.2"], "fixed.test": "127.0.0.4" };
    const { element, unmount } = mountComponent(EditObject, {
        provide: homeProvider(),
        props: { object, multiple: true, onChanged: (value) => changes.push(value) }
    });
    const rows = element.querySelectorAll(".main-edit-list-view");
    assert.equal(rows.length, 2);
    const inputs = rows[0].querySelectorAll("input");
    assert.equal(inputs.length, 2);
    inputs[1].value = "127.0.0.3";
    inputs[1].dispatchEvent(new Event("input"));
    assert.deepEqual(changes[0], { ...object, "example.test": ["127.0.0.1", "127.0.0.3"] });
    assert.equal(object["example.test"][1], "127.0.0.2");
    unmount();
});

test("macOS TUN DNS tooltip and reset dialog follow both languages and preserve DNS edits", async () => {
    const selection = Vue.reactive({ language: 0 });
    const labels = createTranslator(() => selection.language);
    const page = createPage({ getLanguage: () => labels });
    const store = Vuex.createStore({
        state: { app: { clashStatus: "connected", userDNS: ["1.1.1.1"], confData: {}, currentProfilePayload: {} } },
        getters: { controllerPort: () => 9090 }
    });
    const settings = { isUsingResetDNSServers: true, resetDNSServers: ["8.8.8.8"] };
    const reset = page.components.ResetDNSSettingsView;
    const dns = mountComponent(
        { ...reset, computed: { ...reset.computed, settings: () => settings } },
        { provide: homeProvider(), store }
    );
    const general = mountComponent(
        {
            ...page,
            computed: {
                ...page.computed,
                settings: () => settings,
                isWindows: () => false,
                isMacOS: () => true,
                isLinux: () => false
            }
        },
        { provide: homeProvider({ newVersionInfo: {} }), store }
    );
    for (const language of [0, 1, 0]) {
        selection.language = language;
        await Vue.nextTick();
        const rendered = dns.element.textContent;
        for (const key of [
            "resetDNSSettings",
            "resetDNSSettingsDescribe",
            "customServers",
            "detectedServers",
            "enable",
            "save"
        ]) {
            assert.ok(rendered.includes(labels[key]()), `${language}/${key}`);
        }
        assert.ok(
            Array.from(general.element.querySelectorAll("[title]"), (node) => node.title).includes(
                labels.resetDNSSettingsHint()
            )
        );
        assert.deepEqual(Array.from(dns.vm.servers), ["8.8.8.8"]);
    }
    dns.vm.servers = ["9.9.9.9"];
    dns.vm.handleSave();
    assert.deepEqual(Array.from(settings.resetDNSServers), ["9.9.9.9"]);
    assert.equal(settings.isUsingResetDNSServers, true);
    assert.deepEqual(Array.from(store.state.app.userDNS), ["1.1.1.1"]);
    dns.unmount();
    general.unmount();
});

function generalRenderFixture() {
    const appState = {
        isDevMode: false,
        clashPath: "profile",
        clashStatus: "connected",
        confData: {},
        isMixinEnable: false,
        isTunEnable: false,
        status: "connected",
        isWindowShow: true,
        isLocalMode: true,
        isLaunching: false,
        isSystemProxyOn: false,
        isSilentUpgraded: false,
        isFirewallRuleExist: false,
        currentProfilePayload: {},
        matchedSSID: "",
        tunSettings: {},
        userDNS: []
    };
    const getters = Object.fromEntries(
        ["resourcesPath", "filesPath", "mixedPort", "clashAxiosClient", "controllerPort", "secret"].map((name) => [
            name,
            () => (name === "controllerPort" ? 9090 : "")
        ])
    );
    const store = Vuex.createStore({ state: { app: appState }, getters });
    const capabilities = {
        computed: {
            settings: () => ({ randomMixedPort: false }),
            isWindows: () => false,
            isMacOS: () => false,
            isLinux: () => true
        }
    };
    return { store, provide: homeProvider({ proxyBusy: false, newVersionInfo: {} }), mixins: [capabilities] };
}

test("Mihomo runtime compares submitted and live values, confirms writes and never renders source credentials", async (t) => {
    const config = {
        "tcp-concurrent": false,
        "find-process-mode": "strict",
        sniffing: true,
        "geox-url": {
            mmdb: "https://geo.example/hidden-path?private-marker",
            "geo-site": "https://data.example/site",
            asn: "https://data.example/asn"
        },
        "global-ua": "internal-marker",
        "ss-config": "not-for-display"
    };
    const table = Array.from({ length: 81 }, (_, index) => ({
        index,
        type: "Domain",
        payload: "test" + index + ".example",
        proxy: "DIRECT",
        extra: {
            disabled: false,
            hitCount: index,
            missCount: 1,
            hitAt: "2026-01-02T03:04:05.100123456Z",
            missAt: "0001-01-01T00:00:00Z"
        }
    }));
    const writes = [];
    const api = {
        getVersion: async () => ({ status: 200, data: { meta: true } }),
        getConfig: async () => ({ status: 200, data: config }),
        getGroups: async () => ({ status: 200, data: { proxies: [{ name: "not-for-display", hidden: true }] } }),
        getRules: async () => ({ status: 200, data: { rules: table } }),
        setRuleDisabled: async (rule, disabled) => {
            if (rule.payload !== table[rule.index].payload) return { status: 409 };
            table[rule.index].extra.disabled = disabled;
            return { status: 204 };
        },
        patchConfig: async (value) => {
            writes.push(value);
            Object.assign(config, value);
            return { status: 204 };
        },
        flushDnsCache: async () => {
            writes.push("dns");
            return { status: 204 };
        },
        flushFakeIpCache: async () => {
            writes.push("fakeip");
            return { status: 204 };
        },
        updateGeoDatabases: async () => {
            writes.push("geo");
            return { status: 204 };
        }
    };
    const labels = createTranslator(1);
    let decision = 1;
    const component = createPage({
        getLanguage: () => labels,
        utilities: { showMessageBox: async () => ({ response: decision }) }
    }).components.MihomoRuntimeView;
    const callbacks = {};
    let opened = 0,
        closed = 0;
    const openStream = (name) => {
        assert.equal(name, "memory");
        opened++;
        return {
            on(event, fn) {
                callbacks[event] = fn;
            },
            terminate() {
                closed++;
            }
        };
    };
    const { vm, element, unmount } = mountComponent(component, {
        props: { api, openStream, profile: { "tcp-concurrent": true } }
    });
    t.after(unmount);
    const settle = async () => {
        await new Promise((resolve) => setImmediate(resolve));
        await Vue.nextTick();
    };
    await settle();
    assert.match(element.textContent, /geo.example/);
    callbacks.message('{"inuse":0}');
    assert.equal(vm.memory, null);
    callbacks.message('{"inuse":1572864}');
    await Vue.nextTick();
    assert.match(element.textContent, /1\.5 MiB/);
    callbacks.message('{"inuse":"not-for-display"}');
    assert.equal(vm.memory, null);
    assert.doesNotMatch(element.textContent, /private-marker|internal-marker|not-for-display|hidden-path/);
    const find = (key) =>
        [...element.querySelectorAll(".runtime-values")].find((row) => row.firstElementChild.textContent === key);
    const concurrent = find("tcp-concurrent");
    assert.equal(concurrent.children[1].textContent, labels.networkEnabled());
    assert.equal(concurrent.querySelector("button").textContent, labels.networkDisabled());
    concurrent.querySelector("button").click();
    await settle();
    assert.equal(find("tcp-concurrent").querySelector("button").textContent, labels.networkEnabled());
    const select = find("find-process-mode").querySelector("select");
    select.value = "off";
    select.dispatchEvent(new window.Event("change"));
    await settle();
    await vm.patch("allow-lan", true);
    assert.equal(vm.message, labels.runtimeFailed());
    await vm.flush("dns");
    await vm.flush("fakeip");
    await vm.updateGeo();
    assert.deepEqual(writes, [{ "tcp-concurrent": true }, { "find-process-mode": "off" }, "dns", "fakeip"]);
    decision = 0;
    config["geox-url"].mmdb = "https://changed.example/mmdb";
    await vm.updateGeo();
    assert.equal(vm.message, labels.runtimeStale());
    assert.equal(writes.includes("geo"), false);
    config["geox-url"].mmdb = "https://changed.example/hidden-path?new-location";
    await vm.updateGeo();
    assert.equal(vm.message, labels.runtimeStale());
    assert.equal(writes.includes("geo"), false);
    assert.doesNotMatch(JSON.stringify(vm.snapshot), /hidden-path|new-location/);
    await vm.updateGeo();
    assert.equal(writes.at(-1), "geo");
    await vm.changeTab();
    assert.equal(element.querySelectorAll(".runtime-rule").length, 40);
    assert.equal(vm.pages, 3);
    assert.equal(vm.rows[0].hitAt, Date.parse("2026-01-02T03:04:05.100Z"));
    assert.equal(vm.rows[0].missAt, null);
    assert.match(element.textContent, /Last hit/);
    vm.query = "test79.";
    await Vue.nextTick();
    assert.equal(vm.rows.length, 1);
    element.querySelector(".runtime-rule button").click();
    await settle();
    assert.equal(table[79].extra.disabled, true);
    table[79].payload = "another.example";
    await vm.toggle(vm.rows[0]);
    assert.equal(vm.message, labels.runtimeStale());
    assert.equal(vm.rows.length, 0);
    assert.equal(table[79].extra.disabled, true);
    api.getRules = async () => {
        throw Error("internal-marker");
    };
    await vm.refresh();
    assert.equal(vm.message, labels.runtimeFailed());
    assert.doesNotMatch(element.textContent, /internal-marker/);
    vm.close();
    assert.equal(opened, 1);
    assert.equal(closed, 1);
    callbacks.message('{"inuse":2048}');
    assert.equal(vm.memory, null);
});

test("the sniffing switch explains an unloaded sniffer and remains usable after a temporary pause", async (t) => {
    for (const enabled of [false, true]) {
        const config = { sniffing: enabled };
        const writes = [];
        const api = {
            getVersion: async () => ({ status: 200, data: { meta: true } }),
            getConfig: async () => ({ status: 200, data: config }),
            getGroups: async () => ({ status: 200, data: { proxies: [] } }),
            patchConfig: async (value) => {
                writes.push(value);
                if (enabled) Object.assign(config, value);
                return { status: 204 };
            }
        };
        const labels = createTranslator(1);
        const component = createPage({ getLanguage: () => labels }).components.MihomoRuntimeView;
        const { vm, element, unmount } = mountComponent(component, {
            props: { api, profile: { sniffer: { enable: enabled } } }
        });
        t.after(unmount);
        await new Promise((resolve) => setImmediate(resolve));
        const button = () => element.querySelector('.runtime-values button[aria-label="sniffing"]');
        assert.equal(button().disabled, !enabled);
        if (!enabled) {
            assert.match(element.textContent, /sniffer\.enable/);
            await vm.patch("sniffing", true);
            assert.deepEqual(writes, []);
            assert.equal(vm.message, labels.runtimeSnifferNeeded());
        } else {
            await vm.patch("sniffing", false);
            assert.equal(button().disabled, false);
            await vm.patch("sniffing", true);
            assert.deepEqual(writes, [{ sniffing: false }, { sniffing: true }]);
        }
    }
});

test("the General runtime dialog retires pending Geo consent on a core or profile change", async (t) => {
    let confirm;
    let updates = 0;
    const fixture = generalRenderFixture();
    const settings = Vue.reactive({ proxyCore: "mihomo" });
    fixture.mixins[0].computed.settings = () => settings;
    fixture.mixins[0].computed.clashApi = () => ({
        getVersion: async () => ({ status: 200, data: { meta: true } }),
        getConfig: async () => ({ status: 200, data: { "geox-url": { mmdb: "https://geo.example/data" } } }),
        getGroups: async () => ({ status: 200, data: { proxies: [] } }),
        updateGeoDatabases: async () => {
            updates++;
            return { status: 204 };
        }
    });
    const { element, unmount } = mountComponent(
        createPage({
            utilities: {
                showMessageBox: () =>
                    new Promise((resolve) => {
                        confirm = resolve;
                    })
            }
        }),
        fixture
    );
    t.after(unmount);
    const open = () => element.querySelector('button[aria-label="runtimeMihomo"]');
    open().click();
    await new Promise((resolve) => setImmediate(resolve));
    element.querySelector(".runtime-geo button").click();
    fixture.store.state.app.currentProfilePayload = { rules: ["MATCH,REJECT"] };
    await Vue.nextTick();
    confirm({ response: 0 });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(element.querySelector(".runtime-pane"), null);
    assert.equal(updates, 0);
    settings.proxyCore = "clash";
    await Vue.nextTick();
    assert.equal(open(), null);
});

test("General page: extracted production component constructs and renders with real Vue", async () => {
    const local = new Proxy(labels, {
        get: (target, key) => (key === "serviceCoreLocal" ? () => "Local core" : target[key])
    });
    const { vm, element, unmount } = mountComponent(createPage({ getLanguage: () => local }), generalRenderFixture());
    vm.serviceDetails.local = true;
    vm.serviceChecking = false;
    await Vue.nextTick();
    assert.ok(element.querySelector(".main-general-view[data-v-357ec510]"));
    assert.match(element.textContent, /0\.20\.39 Opt-3/);
    assert.match(element.textContent, /port/);
    assert.doesNotMatch(element.textContent, /Local core/);
    assert.ok(element.querySelector('[title="Local core"] [role="img"][aria-label="Local core"]'));
    unmount();
});

test("General distinguishes the TUN switch, submitted configuration and core report without opening a dialog", async (t) => {
    for (const locale of ["zh-CN", "en-US"]) {
        const labels = createTranslator(locale);
        const { general: page } = pageOptions(
            labels,
            {
                platform: { isWindows: () => true, isMacOS: () => false, isLinux: () => false },
                processObject: { platform: "win32" },
                profileNetworkEffects: { hasTap: async () => true }
            },
            { Hint, SwitchView: EmptyComponent, InfoIcon: EmptyComponent, EscCapture: createEscCapture() }
        );
        const fixture = generalRenderFixture();
        fixture.mixins[0].computed.isWindows = () => true;
        fixture.mixins[0].computed.isLinux = () => false;
        const home = Vue.reactive({ proxyBusy: false, newVersionInfo: {}, coreRunRevision: 1 });
        const app = fixture.store.state.app;
        app.clashStatus =
            require("../../main/src/renderer/features/application-state/status").connectionStatus.CONNECTED;
        let reads = 0,
            response,
            dialog;
        const api = {
            isReady: () => true,
            getConfig: async () => {
                reads++;
                return response;
            }
        };
        fixture.mixins.push({ computed: { clashApi: () => api } });
        const { vm, element, unmount } = mountComponent(page, { ...fixture, provide: homeProvider(home) });
        t.after(unmount);
        vm.$select = async ({ message }) => {
            dialog = message;
            return [1];
        };
        async function applied(requested, submitted, data) {
            home.profileActivation = { phase: "applying", coreRevision: 1 };
            await Vue.nextTick();
            response = { status: 200, data };
            app.isTunEnable = requested;
            app.currentProfilePayload = { tun: { enable: submitted } };
            home.profileActivation = { phase: "applied", runningTime: 1, coreRevision: 1 };
            await new Promise(setImmediate);
        }
        await applied(true, true, { tun: { enable: true } });
        assert.ok(!element.textContent.includes(labels.networkCoreTunOn()));
        assert.equal(element.querySelector('[role="alert"]'), null);
        await applied(true, true, { tun: { enable: false } });
        assert.equal(reads, 2);
        assert.equal(dialog, undefined);
        assert.equal(element.querySelector('[role="alert"]')?.textContent.trim(), labels.tunStillOff());
        assert.equal(app.isTunEnable, true);
        assert.equal(app.currentProfilePayload.tun.enable, true);
        const preview = [...element.querySelectorAll(".tun-settings-icon")].find(
            (icon) => icon.textContent.trim() === "memory"
        );
        preview.click();
        await Vue.nextTick();
        const submitted = labels.networkAppliedState() + " TUN: " + labels.networkEnabled();
        assert.equal(dialog.split("\n")[0], submitted);
        assert.ok(dialog.split("\n").includes(labels.networkTapUntracked()));
        assert.ok(!dialog.includes(labels.networkLegacyTapActive()));
        assert.ok(dialog.includes(labels.networkCoreTunOff()));
        assert.ok(dialog.includes(labels.networkTunNotActive()));
        home.tun2socks = {};
        preview.click();
        await Vue.nextTick();
        assert.equal(dialog.split("\n")[0], submitted);
        assert.ok(dialog.split("\n").includes(labels.networkTapTracked()));
        assert.ok(!dialog.includes(labels.networkTapUntracked()));
        assert.ok(dialog.includes(labels.networkLegacyTapActive()));
        assert.ok(
            dialog.includes([labels.general(), labels.tapAdapter(), labels.manage(), labels.tapDisable()].join(" → "))
        );
        assert.doesNotMatch(dialog, /TAP 网卡正在运行|TAP adapter is running|自动启动 TAP 网卡|Auto-start TAP adapter/);
        const tap = [...element.querySelectorAll(".item")].find((row) => row.textContent.includes(labels.tapAdapter()));
        const manage = tap.querySelector(".clickable");
        assert.equal(manage.textContent.trim(), labels.manage());
        manage.click();
        await Vue.nextTick();
        assert.equal(element.querySelector('[data-tap-mode="disabled"]').textContent.trim(), labels.tapDisable());
        vm.isTapManagementVisible = false;
        assert.equal(reads, 2);
        home.tun2socks = null;
        await applied(true, true, {});
        assert.ok(!element.textContent.includes(labels.networkCoreTunUnknown()));
        assert.equal(element.querySelector('[role="alert"]'), null);
        assert.ok(!vm.networkWarnings.includes("networkTunNotActive"));
        preview.click();
        await Vue.nextTick();
        assert.ok(dialog.includes(labels.networkCoreTunUnknown()));
        await applied(true, false, { tun: { enable: false } });
        assert.ok(vm.networkWarnings.includes("networkTunOverridden"));
        assert.ok(!vm.networkWarnings.includes("networkTunNotActive"));
        assert.ok(element.textContent.includes(labels.tunDisabledByMixin()));
        home.proxyOperation = "tun";
        await Vue.nextTick();
        assert.ok(!element.textContent.includes(labels.tunDisabledByMixin()));
        home.proxyOperation = "";
        await Vue.nextTick();
        assert.ok(element.textContent.includes(labels.tunDisabledByMixin()));
        await applied(false, false, { tun: { enable: true } });
        assert.equal(element.querySelector('[role="alert"]')?.textContent.trim(), labels.tunStillOn());
        assert.ok(vm.networkWarnings.includes("networkTunStillActive"));
        await applied(true, true, { tun: { enable: true } });
        assert.ok(!element.textContent.includes(labels.networkCoreTunOn()));
        assert.equal(element.querySelector('[role="alert"]'), null);
        assert.equal(reads, 6);
        preview.click();
        await Vue.nextTick();
        assert.ok(dialog.includes(labels.networkCoreTunOn()));
        assert.doesNotMatch(dialog, /Core reports TUN|核心回报 TUN/);
        await applied(false, false, { tun: { enable: false } });
        assert.ok(!element.textContent.includes(labels.networkCoreTunOff()));
        assert.equal(element.querySelector('[role="alert"]'), null);
        await applied(false, true, { tun: { enable: true } });
        assert.ok(element.textContent.includes(labels.tunEnabledByConfig()));
        home.proxyOperation = "tun";
        await Vue.nextTick();
        assert.ok(!element.textContent.includes(labels.tunEnabledByConfig()));
        home.proxyOperation = "";
        await Vue.nextTick();
        assert.ok(element.textContent.includes(labels.tunEnabledByConfig()));
        home.coreRunRevision++;
        await Vue.nextTick();
        assert.ok(!element.textContent.includes(labels.tunEnabledByConfig()));
        assert.ok(!element.textContent.includes(labels.networkCoreTunOn()));
        assert.equal(reads, 8);

        // A Wi-Fi policy can change the switch while the startup write is unknown.
        app.isTunEnable = true;
        home.profileActivation = { phase: "unknown", coreRevision: home.coreRunRevision, startupTunUnconfirmed: true };
        await Vue.nextTick();
        assert.equal(element.querySelector('[role="alert"]'), null);
        app.matchedSSID = "fixture";
        app.isTunEnable = false;
        await new Promise(setImmediate);
        assert.equal(reads, 9);
        assert.equal(vm.networkProfile, null);
        assert.equal(vm.networkStateKnown, false);
        assert.equal(element.querySelector('[role="alert"]')?.textContent.trim(), labels.tunUnknownOn());
        app.isTunEnable = true;
        await Vue.nextTick();
        assert.equal(element.querySelector('[role="alert"]'), null);
        for (const data of [{}, { tun: { enable: false } }]) {
            response = { status: 200, data };
            home.profileActivation = { phase: "unknown", coreRevision: home.coreRunRevision };
            app.isTunEnable = false;
            await new Promise(setImmediate);
            assert.equal(element.querySelector('[role="alert"]'), null);
        }
        let release;
        response = new Promise((resolve) => (release = resolve));
        home.profileActivation = { phase: "unknown", coreRevision: home.coreRunRevision };
        await Vue.nextTick();
        assert.equal(reads, 12);
        home.coreRunRevision++;
        release({ status: 200, data: { tun: { enable: true } } });
        await new Promise(setImmediate);
        assert.equal(element.querySelector('[role="alert"]'), null);
    }
});

test("mounted General views guard dashboard clicks separately and release a failed prompt", async (t) => {
    const dialogs = [],
        opens = [],
        requests = [],
        alerts = [];
    const locale = Vue.ref("en-US");
    const labels = createTranslator(() => locale.value);
    const pages = pageOptions(
        labels,
        {
            platform: { isWindows: () => false, isMacOS: () => false, isLinux: () => true },
            utilities: {
                showMessageBox: (options) =>
                    new Promise((resolve, reject) => dialogs.push({ options, resolve, reject }))
            },
            electron: {
                shell: { openExternal: async (...args) => opens.push(args) },
                ipcRenderer: { invoke: async (...args) => requests.push(args) }
            }
        },
        { Hint, SwitchView: EmptyComponent, InfoIcon: EmptyComponent }
    );
    const Router = require("vue-router");
    const { createRendererRouter } = require("../../main/src/renderer/features/renderer-ui/router");
    function resolveGeneral(components) {
        const router = createRendererRouter({ Router, pages: components, history: Router.createMemoryHistory() });
        const page = router.resolve("/home/general").matched.at(-1).components.default;
        assert.equal(page.__scopeId, "data-v-357ec510");
        return page;
    }
    // A swapped factory and route can still agree with each other.
    assert.throws(
        () => resolveGeneral({ ...pages, general: pages.proxy, proxy: pages.general }),
        assert.AssertionError
    );
    const general = resolveGeneral(pages);
    const mount = () => {
        const fixture = generalRenderFixture();
        fixture.store.state.app.clashStatus =
            require("../../main/src/renderer/features/application-state/status").connectionStatus.CONNECTED;
        const view = mountComponent(general, {
            ...fixture,
            globals: { $alert: async (msg) => alerts.push(msg) }
        });
        t.after(view.unmount);
        const click = () => {
            const button = Array.from(view.element.querySelectorAll(".clickable")).find((button) =>
                button.textContent.includes("(9090)")
            );
            assert.ok(button);
            button.click();
        };
        return { ...view, click };
    };
    const a = mount(),
        b = mount();
    a.click();
    a.click();
    b.click();
    assert.equal(dialogs.length, 2);
    assert.equal(dialogs[0].options.detail, createTranslator(1).dashboardPrivacy({ address: "http://127.0.0.1:9090" }));
    dialogs[0].reject(Error("closed"));
    dialogs[1].resolve({ response: 0 });
    await new Promise(setImmediate);
    assert.deepEqual(opens, []);
    locale.value = "zh-CN";
    await Vue.nextTick();
    a.click();
    b.click();
    assert.equal(dialogs.length, 4);
    assert.equal(dialogs[2].options.detail, createTranslator(0).dashboardPrivacy({ address: "http://127.0.0.1:9090" }));
    let left = 0;
    general.beforeRouteLeave.call(a.vm, {}, {}, () => left++);
    assert.equal(left, 1);
    dialogs[2].resolve({ response: 1 });
    await new Promise(setImmediate);
    assert.deepEqual(opens, []);
    dialogs[3].resolve({ response: 1 });
    await new Promise(setImmediate);
    assert.deepEqual(opens, [["https://yacd.haishan.me/"]]);
    assert.deepEqual(alerts, []);
    assert.deepEqual(requests, []);
    b.element.querySelector(".title-name").click();
    assert.deepEqual(requests, [["window", "reload"]]);
});

test("the error view opens only its own current home directory and stops its refresh", async () => {
    const labels = createTranslator(0);
    const calls = [],
        stopped = [];
    const pages = pageOptions(labels, {
        electron: { shell: {}, ipcRenderer: { invoke: async (...args) => calls.push(args) } },
        readCoreLog: async () => "level=fatal fixture",
        scheduler: {
            add(_task, interval) {
                assert.equal(interval, 2000);
                return "error-view";
            },
            stop: (id) => stopped.push(id)
        }
    });
    const fixture = generalRenderFixture();
    fixture.store.state.app.logFilePath = "fixture";
    const { element, unmount } = mountComponent(pages.general.components.ErrorView, fixture);
    try {
        await new Promise(setImmediate);
        const open = Array.from(element.querySelectorAll(".error-hint")).find(
            (button) => button.textContent === labels.homeDirectory()
        );
        assert.ok(open);
        open.click();
        fixture.store.state.app.clashPath = "";
        await Vue.nextTick();
        open.click();
        assert.deepEqual(calls, [["application-folder", "home", "profile"]]);
    } finally {
        unmount();
    }
    assert.deepEqual(stopped, ["error-view"]);
});

test("General keeps the terminal shortcut separate from editing the displayed port", async (t) => {
    for (const windows of [false, true]) {
        const prompts = [],
            copies = [],
            launches = [];
        const page = createPage({
            platform: { isMacOS: () => false, isWindows: () => windows, isLinux: () => !windows },
            cache: { get: () => false, put() {} },
            getNetworkInterfaces: async () => [],
            electron: { clipboard: { writeText: (value) => copies.push(value) } },
            terminal: { open: (...args) => launches.push(args) },
            utilities: { notify() {} }
        });
        const { element, vm, unmount } = mountComponent(page, generalRenderFixture());
        t.after(unmount);
        vm.port = 7890;
        // On Windows choose "copy only", then provide a custom command.
        const choices = windows ? [3, 2] : [];
        let selectors = 0;
        vm.$select = async () => {
            selectors++;
            return [choices.shift()];
        };
        vm.$input = async ({ data }) => {
            prompts.push(data[0].key);
            if (data[0].key === "command") return { command: "fixture %mixedPort%" };
            throw Error("cancelled");
        };
        await Vue.nextTick();
        const row = element.querySelector(".main-general-view .content .item");
        row.querySelector('[title="terminal"] .control-icon').click();
        await new Promise(setImmediate);
        assert.deepEqual(prompts, ["command"]);
        assert.deepEqual(copies, ["fixture 7890"]);
        row.querySelector(".clickable").click();
        await new Promise(setImmediate);
        assert.deepEqual(prompts, ["command", "port"]);
        assert.deepEqual(copies, ["fixture 7890"]);
        assert.deepEqual(launches, []);
        assert.equal(selectors, windows ? 2 : 0);
        assert.deepEqual(choices, []);
        assert.equal(vm.port, 7890);
    }
});

test("General keeps a stopped or unconfirmed port editable without showing the last saved number", async () => {
    for (const locale of ["zh-CN", "en-US"]) {
        const labels = createTranslator(locale);
        const getLanguage = () => labels;
        const page = createPage({
            getLanguage,
            cache: { get: () => false },
            keys: { AUTO_LAUNCH: "auto" },
            platform: { isMacOS: () => false, isWindows: () => false, isLinux: () => true },
            connectedStatus: "connected",
            coreConfigRepository: { metadata: async () => ({ geoipModifiedAt: 0 }) },
            moment: () => ({ format: () => "today" })
        });
        const fixture = generalRenderFixture();
        const home = Vue.reactive({
            proxyBusy: false,
            newVersionInfo: {},
            clashMixedPort: 7890,
            isResolvingMixedPortConflict: false
        });
        let actual = 7890,
            writes = 0;
        const api = {
            isReady: () => true,
            getConfig: async () => ({ status: 200, data: { "mixed-port": actual, "log-level": "info" } }),
            getVersion: async () => ({ status: 200, data: { version: "fixture" } }),
            patchConfig: async () => {
                writes++;
            }
        };
        fixture.mixins.push({ computed: { clashApi: () => api } });
        const { element, vm, unmount } = mountComponent(page, {
            ...fixture,
            provide: homeProvider(home)
        });
        const input = [];
        vm.$input = async ({ data }) => {
            input.push(data[0].placeholder);
            throw Error("cancelled");
        };
        const button = () => element.querySelector(".main-general-view .content .item .clickable");
        await vm.setupComponent();
        await Vue.nextTick();
        assert.equal(button().textContent.trim(), "7890");
        for (const value of [0, -1, 31002]) {
            home.isResolvingMixedPortConflict = true;
            home.clashMixedPort = value;
            await Vue.nextTick();
            home.isResolvingMixedPortConflict = false;
            await Vue.nextTick();
            assert.equal(button().textContent.trim(), value === -1 ? labels.unknown() : String(value));
            assert.equal(button().title, value === 0 ? labels.mixedPortUnavailable() : "");
            button().click();
            await Vue.nextTick();
            assert.equal(input.at(-1), value > 0 ? value : "");
        }
        assert.equal(input.length, 3);
        assert.equal(writes, 0);
        actual = 26001;
        await vm.setupComponent();
        await Vue.nextTick();
        assert.equal(button().textContent.trim(), "26001");
        unmount();
    }
});

test("General page: the composed page handles each Home Directory button result in both languages", async () => {
    for (const language of [0, 1]) {
        const labels = createTranslator(language);
        const alerts = [],
            requests = [];
        let respond, reject;
        const { general: page } = pageOptions(
            labels,
            {
                electron: {
                    ipcRenderer: {
                        invoke: (...args) => {
                            requests.push(args);
                            return new Promise((done, fail) => {
                                respond = done;
                                reject = fail;
                            });
                        }
                    }
                }
            },
            { Hint, SwitchView: EmptyComponent, InfoIcon: EmptyComponent }
        );
        const fixture = generalRenderFixture();
        fixture.store.state.app.clashStatus =
            require("../../main/src/renderer/features/application-state/status").connectionStatus.CONNECTED;
        const { element, vm, unmount } = mountComponent(page, fixture);
        vm.$alert = async (message) => alerts.push(message);
        const button = Array.from(element.querySelectorAll(".clickable")).find(
            (button) => button.textContent.trim() === labels.openFolder()
        );
        assert.ok(button);
        for (const result of ["error", "success", "rejection", "unmounted"]) {
            const count = requests.length;
            button.click();
            assert.equal(requests.length, count + 1);
            assert.deepEqual(requests.at(-1), ["application-folder", "home", "profile"]);
            assert.deepEqual(alerts, []);
            if (result === "unmounted") unmount();
            if (result === "rejection") reject(Error("private error"));
            else respond(result === "success" ? "" : "private path");
            await new Promise(setImmediate);
            const expected =
                result === "error" || result === "rejection"
                    ? [{ title: labels.homeDirectory(), content: labels.homeDirectoryOpenFailed() }]
                    : [];
            assert.deepEqual(alerts.splice(0), expected);
        }
    }
});

test("General page: extracted editors preserve model events and error repair uses localized confirmation", async () => {
    const page = createPage();
    const EditList = page.components.TunSettingsView.components.EditList;
    let changed;
    const { vm: list, unmount } = mountState(EditList, {
        provide: homeProvider(),
        props: {
            list: ["one"],
            onChanged: (value) => {
                changed = value;
            }
        }
    });
    list.handleAddItem();
    assert.deepEqual(changed, ["one", ""]);
    list.handleChangeItem({ target: { value: "two" } }, 0);
    assert.deepEqual(changed, ["two"]);

    const calls = [];
    const customLabels = new Proxy({}, { get: (_target, key) => () => String(key) });
    const repairedPage = createPage({
        getLanguage: () => customLabels,
        utilities: {
            buildTunConfig: (value) => value,
            showMessageBox: async (options) => {
                calls.push(options);
                return { response: 1 };
            }
        }
    });
    await repairedPage.components.ErrorView.methods.autoFix.call({
        $emit(event) {
            assert.equal(event, "repair");
            calls.push("repair");
        }
    });
    assert.deepEqual(calls[0].buttons, ["no", "yes"]);
    assert.equal(calls[1], "repair");
    unmount();
});

test("General page: production entry delegates without duplicate page owners", () => {
    assertRendererComposition("createGeneralPage", [
        'name: "TunSettingsView"',
        'name: "EditListView"',
        'name: "EditObjectView"',
        'name: "ResetDNSSettingsView"',
        'name: "InterfacesView"',
        "lg.yes()"
    ]);
});

test("General page: named factory composes the page component", () => {
    const component = createPage({
        utilities: {
            buildTunConfig: (value) => ({ generated: value.ipv6 }),
            showMessageBox: async () => ({ response: 0 })
        }
    });
    assert.equal(typeof component.render, "function");
    assert.equal(component.__scopeId, "data-v-357ec510");
    assert.equal(component.components.TunSettingsView.__scopeId, "data-v-b6dface2");
    assert.deepEqual(component.components.TunSettingsView.computed.obj.call({ $data: { ipv6: true } }), {
        generated: true
    });
});
