"use strict";

const { homeProvider } = require("../fixtures/home-workflow");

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
    const workflow = {
        data: () => ({
            iconPath: "logo.png",
            port: 7890,
            logLevel: "info",
            isAllowLan: false,
            bindAddress: "",
            isIPV6: false,
            clashCoreVersion: "1.0.0",
            geoipUpdateTime: "today",
            serviceNeedUpdate: false,
            autoLaunch: false,
            isTunSettingsVisible: false,
            isInterfacesVisible: false,
            isResetDNSSettingsVisible: false,
            isFetchingFirewallRule: false
        }),
        watch: {},
        computed: {
            autoLaunchHint: () => "auto launch",
            isShowNewIcon: () => false,
            serviceModeText: () => "Local core",
            serviceModeColor: () => "#DE5034"
        },
        methods: { serviceStatusMessage: () => "Helper installed\nHelper reachable\nLocal core" },
        mounted() {},
        beforeRouteEnter() {},
        beforeRouteLeave() {}
    };
    return createGeneralPage({
        defineComponent,
        Vuex,
        getLanguage: () => labels,
        version: "0.20.39 Opt-3",
        workflow,
        components: {
            SelectView: EmptyComponent,
            SwitchView: EmptyComponent,
            SimpleInput: EmptyComponent,
            EscCapture: createEscCapture(),
            InfoIcon: EmptyComponent,
            Hint
        },
        shell: { openPath() {}, openExternal() {} },
        fs: { readFileSync: () => Buffer.from("") },
        yaml: { stringify: (value) => JSON.stringify(value) },
        platform: { isWindows: () => false, isMacOS: () => false },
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

test("macOS TUN DNS tooltip and reset dialog follow both languages and preserve DNS edits", async () => {
    const selection = Vue.reactive({ language: 0 });
    const labels = createTranslator(() => selection.language);
    const page = createPage({ getLanguage: () => labels });
    const store = Vuex.createStore({
        state: { app: { userDNS: ["1.1.1.1"], confData: {}, currentProfilePayload: {} } },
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
        { provide: homeProvider(), store }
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

test("General page: extracted production component constructs and renders with real Vue", () => {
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
    const { element, unmount } = mountComponent(createPage(), {
        store,
        provide: homeProvider(),
        mixins: [capabilities]
    });
    assert.ok(element.querySelector(".main-general-view[data-v-357ec510]"));
    assert.match(element.textContent, /0\.20\.39 Opt-3/);
    assert.match(element.textContent, /port/);
    assert.doesNotMatch(element.textContent, /Local core/);
    assert.ok(element.querySelector('[title="Local core"] [role="img"][aria-label="Local core"]'));
    unmount();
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
