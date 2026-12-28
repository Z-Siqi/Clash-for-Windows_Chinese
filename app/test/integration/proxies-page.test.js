"use strict";

const { mountView } = require("../fixtures/mount-view");

const { homeWorkflow, homeProvider } = require("../fixtures/home-workflow");
const { homePage } = require("../fixtures/home-page");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Vue = require("vue");
const Vuex = require("vuex");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const { createProxiesPage } = require("../../main/src/renderer/features/proxies/page");
const { rendererPath } = require("../fixtures/renderer-harness");
const { assertRendererComposition } = require("../fixtures/assert-renderer-composition");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { createProvidersPage } = require("../../main/src/renderer/features/providers/page");
const { createAppMutations } = require("../../main/src/renderer/features/application-state/mutations");

const EmptyComponent = {
    render() {
        return require("vue").h("span", this.$slots.default?.());
    }
};
const labels = new Proxy({}, { get: (_target, key) => () => (key === "timeout" ? "Timeout" : String(key)) });

test("proxy Run script menu hides only for an explicitly disabled action-script setting", async () => {
    const page = createPage();
    for (const enabled of [undefined, true, false]) {
        let items;
        await page.methods.handleProxyRightClick.call(
            {
                proxyInMode: [],
                settings: { actionScriptsEnabled: enabled },
                $menu: (menu) => {
                    items = menu;
                }
            },
            {},
            "Node"
        );
        assert.equal(items.find((item) => item.icon === "code").hide, enabled === false);
    }
    assert.doesNotThrow(() => page.methods.scrollToSelected.call({ $refs: {} }, 0));
});

function createPage(overrides = {}) {
    return createProxiesPage({
        defineComponent,
        Hint: EmptyComponent,
        Navigator: EmptyComponent,
        Vuex,
        CancelToken: class {},
        cache: { get: () => null, put() {} },
        keys: {},
        lodash: require("../../main/node_modules/lodash"),
        runUserScript: async (value) => value,
        cloneJson: (value) => JSON.parse(JSON.stringify(value)),
        proxyScriptType: "proxy",
        connectedStatus: "connected",
        scheduler: { add: () => "timer", stop() {} },
        getLanguage: () => labels,
        ...overrides
    });
}

test("retained Proxies instances refresh after configuration apply and provider updates", async (t) => {
    let node = "original";
    const api = {
        isReady: () => true,
        getProxies: async () => ({ data: { proxies: { Auto: { type: "Selector", all: [node], history: [] } } } }),
        getProxyProviders: async () => ({ data: { providers: {} } }),
        updateProxyProvider: async () => {
            node = "provider-updated";
            return { status: 204 };
        }
    };
    const store = Vuex.createStore({
        modules: {
            app: {
                state: { profileRefreshTimes: 0, proxyRefreshTimes: 0, settings: {} },
                mutations: createAppMutations({ path, connectionStatus: {} })
            }
        },
        getters: { clashAxiosClient: () => ({}) }
    });
    const vmView = mountView(
        {
            mixins: [createPage()],
            computed: {
                clashApi: () => api,
                settings: () => ({})
            }
        },
        { provide: homeProvider(), store }
    );
    const vm = vmView.vm;

    const flush = async () => {
        await Vue.nextTick();
        await new Promise((resolve) => setImmediate(resolve));
    };
    await vm.fetchData();
    const mountedElement = vmView.element;
    const visibleNode = () => vm.proxies[0].data.all[0].name;
    assert.equal(visibleNode(), "original");
    node = "subscription-updated";
    store.commit("ADD_PROFILE_REFRESH_TIMES", { times: 1 });
    await flush();
    assert.equal(visibleNode(), "subscription-updated");
    const providerPage = createProvidersPage({
        defineComponent,
        Vuex,
        getLanguage: () => labels,
        onProxyProviderUpdated: () => store.commit("ADD_PROXY_REFRESH_TIMES", { times: 1 })
    });
    const providers = {
        providers: [{ name: "remote", vehicleType: "HTTP" }],
        updateAbortCtl: new AbortController(),
        clashApi: api,
        fetchSingleData: async () => {
            throw Error("provider detail read failed");
        }
    };
    await providerPage.methods.handleProviderUpdate.call(providers, 0);
    await flush();
    assert.equal(visibleNode(), "provider-updated");
    assert.equal(vmView.element, mountedElement);
    api.updateProxyProvider = async () => ({ status: 500, data: {} });
    await providerPage.methods.handleProviderUpdate.call(providers, 0);
    assert.equal(store.state.app.proxyRefreshTimes, 1);
});

test("Proxies polling across suspend and the Home wake probe defers only the transient read warning", async (t) => {
    for (const scenario of [
        "suspended",
        "checking",
        "in flight",
        "in flight during apply",
        "long outage",
        "still failing",
        "previous failure"
    ])
        await t.test(scenario, async (t) => {
            const duringApply = scenario === "in flight during apply";
            const inFlight = scenario === "in flight" || duringApply;
            const labels = createTranslator(1);
            const store = Vuex.createStore({
                modules: {
                    app: {
                        state: {
                            profileRefreshTimes: 0,
                            proxyRefreshTimes: 0,
                            clashAxiosFlyingRequestCount: 0,
                            settings: {},
                            mode: "rule"
                        }
                    }
                }
            });
            let poll,
                release,
                finishApply,
                interrupt,
                entered,
                reads = 0,
                writes = 0,
                offline = false;
            const probe = new Promise((resolve) => {
                release = resolve;
            });
            const applying = new Promise((resolve) => {
                finishApply = resolve;
            });
            const start = new Promise((resolve) => {
                entered = resolve;
            });
            const api = {
                isReady: () => true,
                async getProxies() {
                    reads++;
                    if (reads === 2 && inFlight) {
                        entered();
                        await new Promise((_, reject) => {
                            interrupt = reject;
                        });
                    }
                    if (offline) throw Error("offline");
                    return {
                        data: {
                            proxies: { Auto: { type: "Selector", now: writes ? "new" : "old", all: ["old", "new"] } }
                        }
                    };
                },
                getProxyProviders: async () => ({ data: {} })
            };
            const home = homePage();
            const parent = {
                proxyBusy: false,
                clashStatus: "connected",
                clashApi: api,
                createClashCoreRuntime: () => ({ getStatus: () => probe }),
                async refreshProfile() {
                    writes++;
                    if (duringApply) await applying;
                    store.state.app.profileRefreshTimes++;
                }
            };
            const page = createPage({
                getLanguage: () => labels,
                scheduler: {
                    add(fn, delay) {
                        assert.equal(delay, 5000);
                        poll = fn;
                        return "proxies";
                    },
                    stop() {}
                }
            });
            const view = mountView(
                {
                    ...page,
                    computed: { ...page.computed, clashApi: () => api, settings: () => store.state.app.settings },
                    methods: { ...page.methods, getMode: async () => {} }
                },
                { provide: home.provide.call(parent), store }
            );
            t.after(() => view.unmount());
            let entering;
            page.beforeRouteEnter({}, {}, (hook) => {
                entering = hook(view.vm);
            });
            await entering;
            view.vm.showSecIdxs = [0];
            await Vue.nextTick();
            assert.equal(view.get(".proxy-hint").text(), "old");
            const pending = inFlight ? poll() : undefined;
            if (pending) await start;
            offline = true;
            const prior = scenario === "previous failure";
            if (prior) {
                await poll();
                assert.equal(view.get('[role="status"]').text(), labels.proxyReadFailed());
            }
            parent.isAppSuspend = true;
            await home.watch.isAppSuspend.call(parent, true);
            if (scenario === "suspended") await poll();
            parent.isAppSuspend = false;
            const waking = home.watch.isAppSuspend.call(parent, false);
            if (duringApply) {
                release({ connected: true });
                await new Promise(setImmediate);
                assert.equal(writes, 1);
                assert.equal(store.state.app.profileRefreshTimes, 0);
            }
            if (pending) {
                interrupt(Error("interrupted"));
                await pending;
                assert.equal(view.findAll(".proxy-item.selected, .proxy-hint").length, 0);
            } else if (scenario !== "suspended") await poll();
            assert.equal(view.find('[role="status"]').exists(), prior);
            assert.equal(writes, duringApply ? 1 : 0);
            assert.equal(reads, pending || prior ? 2 : 1);
            if (scenario === "long outage") {
                await poll();
                assert.equal(reads, 2);
                assert.equal(view.get('[role="status"]').text(), labels.proxyReadFailed());
                assert.equal(view.findAll(".proxy-item.selected, .proxy-hint").length, 0);
            }
            offline = scenario === "still failing";
            const before = reads;
            if (duringApply) finishApply();
            else release({ connected: true });
            await waking;
            await new Promise(setImmediate);
            assert.equal(writes, 1);
            assert.equal(reads, before + 1);
            if (offline) {
                assert.equal(view.get('[role="status"]').text(), labels.proxyReadFailed());
                assert.equal(view.findAll(".proxy-item.selected, .proxy-hint").length, 0);
                offline = false;
                await poll();
            }
            assert.equal(view.find('[role="status"]').exists(), false);
            assert.equal(view.get(".proxy-hint").text(), "new");
            assert.equal(writes, 1);
        });
});

async function mountProxySelection(locale, selectProxy) {
    const alerts = [];
    const errors = [];
    const effects = [];
    const home = {
        proxyBusy: false,
        coreRunRevision: 1,
        profileApplyRevision: 1,
        profilesPath: "first",
        profileActivation: { directory: "first", coreRevision: 1 },
        persistSelectedProxy: (...choice) => effects.push(["persist", ...choice]),
        breakConnections: (group) => effects.push(["disconnect", group])
    };
    const store = Vuex.createStore({
        modules: { app: { state: { profileRefreshTimes: 0, proxyRefreshTimes: 0, settings: {}, mode: "rule" } } }
    });
    const api = {
        isReady: () => true,
        getProxies: async () => ({
            data: { proxies: { Auto: { type: "Selector", now: "selected", all: ["selected", "other"] } } }
        }),
        getProxyProviders: async () => ({ data: { providers: {} } }),
        selectProxy
    };
    const page = createPage({ getLanguage: () => createTranslator(locale) });
    const view = mountView(
        {
            ...page,
            computed: { ...page.computed, clashApi: () => api, settings: () => store.state.app.settings }
        },
        {
            provide: homeProvider(home),
            store,
            plugins: [(app) => (app.config.errorHandler = () => errors.push("vue"))],
            globals: {
                async $alert(options) {
                    alerts.push(options);
                    throw Error("dismissed");
                }
            }
        }
    );
    view.vm.showSecIdxs = [0];
    await view.vm.fetchData();
    const click = () => view.findAll(".proxy-item")[1].trigger("click");
    return { view, home, page, click, alerts, errors, effects };
}

test("a proxy click reports only the unconfirmed choice in the active language, without changing selection", async () => {
    for (const locale of [0, 1]) {
        const labels = createTranslator(locale);
        let attempt = 0;
        const { view, click, alerts, errors, effects } = await mountProxySelection(locale, async () => {
            if (++attempt === 1) return { status: 400 };
            if (attempt === 2) throw Object.assign(Error("private rejection"), { response: { status: 400 } });
            if (attempt === 3) throw Error("private transport failure");
            return { status: 204 };
        });
        for (let count = 1; count <= 3; count++) {
            await click();
            await new Promise(setImmediate);
            assert.equal(attempt, count);
            assert.deepEqual(errors, []);
            assert.equal(alerts.length, count);
            assert.deepEqual(alerts.at(-1), { title: labels.proxies(), content: labels.proxySelectionUnconfirmed() });
            assert.match(alerts.at(-1).content, locale ? /check/i : /核对/);
            assert.equal(view.get(".proxy-hint").text(), "selected");
            assert.deepEqual(effects, []);
        }
        await click();
        await new Promise(setImmediate);
        assert.equal(view.get(".proxy-hint").text(), "other");
        assert.deepEqual(effects, [
            ["persist", "Auto", "other"],
            ["disconnect", "Auto"]
        ]);
        assert.equal(alerts.length, 3);
        assert.deepEqual(errors, []);
        view.unmount();
    }
});

test("canceled and obsolete proxy clicks cannot alert or publish into another selection", async () => {
    for (const reason of ["canceled", "left", "busy", "directory", "core", "profile", "newer"]) {
        let reject;
        const { view, home, page, click, alerts, errors, effects } = await mountProxySelection(1, async () => {
            if (reject) return { status: 204 };
            return new Promise((_resolve, fail) => {
                reject = fail;
            });
        });
        await click();
        if (reason === "left") page.beforeRouteLeave.call(view.vm, {}, {}, () => {});
        if (reason === "busy") home.proxyBusy = true;
        if (reason === "directory") home.profilesPath = "second";
        if (reason === "core") home.coreRunRevision++;
        if (reason === "profile") home.profileApplyRevision++;
        if (reason === "newer") await click();
        reject(Object.assign(Error("unconfirmed"), { code: reason === "canceled" ? "ERR_CANCELED" : "ECONNRESET" }));
        await new Promise(setImmediate);
        assert.deepEqual(alerts, [], reason);
        assert.deepEqual(errors, [], reason);
        assert.deepEqual(
            effects,
            reason === "newer"
                ? [
                      ["persist", "Auto", "other"],
                      ["disconnect", "Auto"]
                  ]
                : [],
            reason
        );
        view.unmount();
    }
});

test("the live proxy page identifies an unconfirmed selection without exposing controller failures", async () => {
    for (const locale of [0, 1]) {
        const labels = createTranslator(locale);
        const store = Vuex.createStore({
            modules: { app: { state: { profileRefreshTimes: 0, proxyRefreshTimes: 0, settings: {}, mode: "rule" } } }
        });
        let failed = false;
        const api = {
            isReady: () => true,
            async getProxies() {
                return {
                    data: { proxies: { Auto: { type: "Selector", now: "selected", all: ["selected", "other"] } } }
                };
            },
            async getProxyProviders() {
                if (failed) throw Error("private failure");
                // The optional endpoint does not exist on every compatible core.
                return { status: 404, data: {} };
            }
        };
        const page = createPage({ getLanguage: () => labels });
        const view = mountView(
            {
                ...page,
                computed: { ...page.computed, clashApi: () => api, settings: () => store.state.app.settings }
            },
            { provide: homeProvider(), store }
        );
        view.vm.showSecIdxs = [0];
        await view.vm.fetchData();
        assert.equal(view.get(".proxy-hint").text(), "selected");
        assert.equal(view.findAll(".proxy-item.selected").length, 1);
        failed = true;
        store.state.app.profileRefreshTimes++;
        await new Promise(setImmediate);
        assert.equal(view.get('[role="status"]').text(), labels.proxyReadFailed());
        assert.equal(view.findAll(".proxy-item").length, 2);
        assert.equal(view.findAll(".proxy-item.selected, .proxy-hint").length, 0);
        assert.ok(!view.text().includes("private"));
        failed = false;
        await view.vm.fetchData();
        assert.equal(view.find('[role="status"]').exists(), false);
        assert.equal(view.get(".proxy-hint").text(), "selected");
        assert.equal(view.findAll(".proxy-item.selected").length, 1);
        view.unmount();
    }
});

test("an older node fetch cannot overwrite a newer provider refresh", async () => {
    const page = createPage();
    let releaseOld;
    let calls = 0;
    const response = (name) => ({ data: { proxies: { Auto: { type: "Selector", all: [name], history: [] } } } });
    const context = {
        ...homeWorkflow(),
        clashApi: {
            isReady: () => true,
            getProxies: () =>
                ++calls === 1
                    ? new Promise((resolve) => {
                          releaseOld = resolve;
                      })
                    : Promise.resolve(response("new")),
            getProxyProviders: async () => ({ data: { providers: {} } })
        },
        findProvider: page.methods.findProvider,
        delayKeyName: "delay",
        testingProxyNames: [],
        settings: {},
        proxies: []
    };
    const old = page.methods.fetchData.call(context);
    await new Promise((resolve) => setImmediate(resolve));
    await page.methods.fetchData.call(context);
    releaseOld(response("old"));
    await old;
    assert.equal(context.proxies[0].data.all[0].name, "new");
});

test("timed-out proxy labels follow the current language without refetching or changing node state", async () => {
    let language = 0;
    const translator = createTranslator(() => language);
    const page = createPage({ getLanguage: () => translator });
    const context = {
        ...homeWorkflow(),
        clashApi: {
            isReady: () => true,
            getProxies: async () => ({
                data: {
                    proxies: {
                        Auto: { type: "Selector", now: "node", all: ["node", "provider-node"], history: [] },
                        node: { history: [{ delay: 0 }] }
                    }
                }
            }),
            getProxyProviders: async () => ({
                data: {
                    providers: {
                        fixture: { proxies: [{ name: "provider-node", history: [{ delay: 0 }] }] }
                    }
                }
            })
        },
        findProvider: page.methods.findProvider,
        delayKeyName: "delay",
        testingProxyNames: [],
        settings: {},
        proxies: []
    };
    await page.methods.fetchData.call(context);
    const nodes = context.proxies.find((group) => group.name === "Auto").data.all;
    assert.deepEqual(
        nodes.map((node) => node.latency),
        [0, 0]
    );
    for (const node of nodes) assert.equal(page.methods.checkBtnText(node), translator.t("timeout"));
    language = 1;
    for (const node of nodes) {
        assert.equal(page.methods.checkBtnText(node), "Timeout");
        assert.equal(node.latency, 0);
    }
    assert.equal(page.methods.checkBtnText({ latency: -1 }), "-- ms");
    assert.equal(page.methods.checkBtnText({ latency: "30 ms" }), "30 ms");
});

test("Proxies page: extracted owner builds proxy groups and provider-backed nodes", async () => {
    const page = createPage();
    const context = {
        ...homeWorkflow(),
        clashApi: {
            isReady: () => true,
            getProxies: async () => ({
                data: {
                    proxies: {
                        GLOBAL: { all: ["Auto"] },
                        Auto: { type: "Selector", now: "node", all: ["node"], history: [] }
                    }
                }
            }),
            getProxyProviders: async () => ({
                data: {
                    providers: {
                        provider: { proxies: [{ name: "node", history: [{ delay: 30 }], udp: true, alive: true }] }
                    }
                }
            })
        },
        findProvider: page.methods.findProvider,
        delayKeyName: "delay",
        testingProxyNames: [],
        settings: { proxyOrder: 0 },
        proxies: []
    };
    await page.methods.fetchData.call(context);
    const auto = context.proxies.find((group) => group.name === "Auto");
    assert.equal(auto.data.all[0].name, "node");
    assert.equal(auto.data.all[0].latency, "30 ms");
    assert.equal(page.__scopeId, "data-v-0729f95b");
    assert.equal(page.components.ProxyModeSwitcher.__scopeId, "data-v-357c3e79");
});

test("Proxies page: extracted owner finds providers and preserves mode-switch cancellation", async () => {
    const page = createPage();
    const provider = { proxies: [{ name: "node" }] };
    assert.deepEqual(page.methods.findProvider({ provider }, "node"), [provider, provider.proxies[0]]);
    let cancelled = 0;
    let selected;
    await page.components.ProxyModeSwitcher.methods.switchMode.call(
        {
            $emit(_name, value) {
                selected = value;
            }
        },
        "rule"
    );
    await page.methods.handleModeSwitch.call(
        {
            ...page.data(),
            axiosCancelTokens: [
                () => {
                    cancelled++;
                }
            ],
            ...homeWorkflow({ proxyBusy: false, requestRoutingMode() {} })
        },
        selected
    );
    assert.equal(cancelled, 1);
    assert.equal(selected, "rule");
});

test("Proxies page: Script mode control follows the selected core", () => {
    const page = createPage();
    const visible = (core) =>
        page.computed.scriptModeVisible.call({
            $store: { state: { app: { settings: { proxyCore: core } } } }
        });
    assert.equal(visible("clash"), true);
    assert.equal(visible("mihomo"), false);
    assert.deepEqual(page.components.ProxyModeSwitcher.props, ["mode", "scriptModeVisible", "disabled"]);

    const Switcher = page.components.ProxyModeSwitcher;
    function buttons(scriptModeVisible) {
        return mountView(Switcher, { props: { mode: "rule", scriptModeVisible } }).get(".btns");
    }
    const clashButtons = buttons(true),
        mihomoButtons = buttons(false);
    assert.equal(clashButtons.classes().includes("compact"), false);
    assert.equal(mihomoButtons.classes().includes("compact"), true);
    assert.equal(clashButtons.element.children.length, 4);
    assert.equal(mihomoButtons.element.children.length, 3);
    assert.equal(mihomoButtons.findAll(".selected").length, 1);
    assert.equal(mihomoButtons.get(".selected .icon").text(), "alt_route");

    const styles = fs.readFileSync(path.resolve(__dirname, "../../build/generated/renderer/styles.css"), "utf8");
    assert.match(styles, /\.btns\.compact\[data-v-357c3e79\]\{[^}]*padding:3px;gap:3px;[^}]*background-color:/);
    assert.match(styles, /\.btns\.compact \.btn\[data-v-357c3e79\]\{flex:1 1 0;[^}]*box-shadow:none/);
    assert.match(styles, /\.btns\.compact \.btn\.normal\[data-v-357c3e79\]\{background-color:transparent/);
    assert.match(styles, /\.selected\[data-v-357c3e79\]\{[^}]*background-color:var\(--mode-switcher-selected-bgc\)/);
    assert.match(styles, /\.btns \.btn\[data-v-357c3e79\]\{[^}]*border-radius:6px;box-shadow:1px/);
});

test("Proxies page: production entry delegates to the named factory", () => {
    assertRendererComposition("createProxiesPage", ["async startLatencyTest", "async switchProxy", "findProvider("]);
});
