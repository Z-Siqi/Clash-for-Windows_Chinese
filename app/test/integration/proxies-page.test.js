"use strict";

const { mountView } = require("../fixtures/mount-view");
const { rendererComponents } = require("../fixtures/renderer-components");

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
const { mergeSettings } = require("../../main/src/shared/features/settings/settings-defaults");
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

test("entering Proxies checks nested groups once and repairs every visible reference without expanding sections", async (t) => {
    const url = "http://127.0.0.1:8080/check";
    const state = {
        settings: { proxyCore: "mihomo", latencyUrl: url, latencyTimeout: 1800, proxyOrder: 1 },
        mode: "rule",
        profileRefreshTimes: 0,
        proxyRefreshTimes: 0,
        clashAxiosFlyingRequestCount: 0
    };
    const store = Vuex.createStore({ modules: { app: { state } } });
    const proxies = {
        GLOBAL: { type: "Selector", all: ["Parent", "Backup", "Inner", "Balance", "Other"] },
        Parent: { type: "Selector", now: "Inner", all: ["node", "Inner", "Balance", "provider-node"] },
        Backup: { type: "Fallback", now: "Inner", all: ["node", "Inner"] },
        Inner: { type: "URLTest", now: "node", all: ["node"], alive: false, history: [{ delay: 0 }] },
        Balance: { type: "LoadBalance", all: ["node"], history: [] },
        Other: { type: "Selector", all: ["node"] },
        node: { type: "Http", alive: true, history: [{ delay: 40 }] }
    };
    const calls = [];
    let finish, poll;
    const pending = new Promise((resolve) => {
        finish = resolve;
    });
    const api = {
        isReady: () => true,
        getProxies: async () => ({ data: { proxies } }),
        getProxyProviders: async () => ({
            data: {
                providers: {
                    fixture: { name: "fixture", proxies: [{ name: "provider-node", history: [{ delay: 0 }] }] }
                }
            }
        }),
        async testProxyDelay(name, { params }, provider) {
            calls.push([name, params, provider?.name]);
            await pending;
            if (provider) return { status: 504, data: {} };
            const delay = name === "Inner" ? 12 : 0;
            proxies[name].history = [{ delay }];
            proxies[name].alive = delay > 0;
            if (!delay) throw Object.assign(Error("unreachable"), { response: { status: 503 } });
            return { data: { delay } };
        }
    };
    const page = createPage({
        scheduler: {
            add(fn) {
                poll = fn;
                return "timer";
            },
            stop() {}
        },
        CancelToken: require("../../main/node_modules/axios").CancelToken
    });
    const view = mountView(
        {
            ...page,
            computed: { ...page.computed, clashApi: () => api, settings: () => store.state.app.settings },
            methods: { ...page.methods, getMode: async () => {} }
        },
        { provide: homeProvider(), store }
    );
    t.after(() => view.unmount());
    const vm = view.vm;
    const enter = async () => {
        let entered;
        page.beforeRouteEnter({}, {}, (hook) => {
            entered = hook(vm);
        });
        await entered;
    };
    await enter();
    assert.deepEqual(calls, [
        ["Inner", { timeout: 1800, url }, undefined],
        ["Balance", { timeout: 1800, url }, undefined],
        ["provider-node", { timeout: 1800, url }, "fixture"]
    ]);
    assert.deepEqual(vm.showSecIdxs, []);
    await poll();
    vm.showSecIdxs = [0, 1];
    vm.hideTimeoutSecNames = ["Parent"];
    await Vue.nextTick();
    const selected = () => view.findAll(".proxy-item.selected");
    assert.equal(selected().length, 2);
    assert.deepEqual(vm.errorIndexes, []);
    assert.equal(view.findAll(".proxy-item.selected .offline").length, 0);
    assert.ok(selected().every((node) => node.get(".time").text() === "- ms" && node.element.style.display !== "none"));
    finish();
    await new Promise(setImmediate);
    assert.deepEqual(vm.errorIndexes, []);
    assert.ok(
        selected().every((node) => node.get(".time.online").text() === "12 ms" && !node.find(".offline").exists())
    );
    const members = (name) => vm.proxyInMode.find((group) => group.name === name).data.all;
    assert.deepEqual(
        members("Parent").map((row) => row.name),
        ["Inner", "node", "Balance", "provider-node"]
    );
    assert.deepEqual(
        members("Backup").map((row) => row.name),
        ["node", "Inner"]
    );
    assert.equal(members("Parent")[2].latency, 0);
    assert.equal(members("Parent")[2].alive, false);
    assert.equal(members("Parent")[3].latency, 0);
    await poll();
    assert.equal(calls.length, 3);
    assert.equal(members("Parent")[0].latency, "12 ms");
    page.beforeRouteLeave.call(vm, {}, {}, () => {});
    proxies.Inner.history = [{ delay: 0 }];
    proxies.Inner.alive = false;
    await enter();
    assert.equal(calls.filter(([name]) => name === "Inner").length, 2);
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
    const page = createPage({
        getLanguage: () => createTranslator(locale),
        Navigator: rendererComponents({ locale }).navigator
    });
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
                $removeEmoji: (text) => text,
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

test("Mini List Width changes only the expanded navigator and leaves the legacy proxy grid intact", async (t) => {
    const style = document.createElement("style");
    style.textContent = fs.readFileSync(
        path.join(__dirname, "../../main/src/renderer/styles/features/proxies/proxies-page.css"),
        "utf8"
    );
    document.head.append(style);
    t.after(() => style.remove());
    const { view, errors } = await mountProxySelection(1);
    const grid = () => {
        const list = window.getComputedStyle(view.get(".proxy-list").element);
        assert.equal(list.marginLeft, "30px");
        assert.equal(list.marginRight, "20px");
    };
    for (const width of [undefined, "156"]) {
        view.vm.settings.proxyMiniListWidth = width;
        await Vue.nextTick();
        const navigator = view.get(".main-proxy-navigator");
        assert.equal(navigator.element.style.width, "20px");
        assert.equal(navigator.text(), "A");
        grid();
        await navigator.get(".item").trigger("mouseover");
        assert.equal(navigator.element.style.width, (width || "100") + "px");
        assert.equal(navigator.text(), "Auto");
        grid();
        await navigator.trigger("mouseleave");
        assert.equal(navigator.element.style.width, "20px");
        grid();
    }
    view.vm.settings.proxyMiniListWidth = "0";
    await Vue.nextTick();
    assert.equal(view.find(".main-proxy-navigator").exists(), false);
    grid();
    assert.deepEqual(errors, []);
});

test("group icons follow live settings, failures, hidden groups and GLOBAL members in both languages", async () => {
    for (const locale of [0, 1]) {
        const labels = createTranslator(locale);
        const { view, errors } = await mountProxySelection(locale);
        const { vm } = view;
        const auto = vm.proxies.find((group) => group.name === "Auto");
        const url = "https://icons.example.test/auto.png";
        vm.$store.state.app.settings = mergeSettings();
        auto.data.icon = url;
        vm.proxies.push({
            name: "GLOBAL",
            data: { type: "Selector", now: "Auto", all: [{ name: "Auto", alive: true, latency: -1 }] }
        });
        await Vue.nextTick();
        const remote = view.get(".proxy-section-name img.group-icon");
        assert.equal(remote.attributes("src"), url);
        assert.equal(remote.attributes("crossorigin"), "anonymous");
        assert.equal(remote.attributes("referrerpolicy"), "no-referrer");
        await remote.trigger("error");
        assert.equal(view.get(".icon-status").attributes("aria-label"), labels.profileIconFailure());
        for (const mode of ["rule", "global"]) {
            vm.$store.state.app.mode = mode;
            vm.settings.allowRemoteGroupIcons = false;
            await Vue.nextTick();
            const name = mode === "rule" ? ".proxy-section-name" : ".proxy-item .item-name";
            assert.ok(view.get(name).text().includes("Auto"));
            assert.equal(view.find(".group-icon, .icon-status, [role=img]").exists(), false);
            vm.settings.allowRemoteGroupIcons = true;
            await Vue.nextTick();
            assert.equal(view.get(name + " img.group-icon").attributes("src"), url);
        }
        vm.settings.allowRemoteGroupIcons = false;
        await Vue.nextTick();
        assert.equal(view.find(".group-icon").exists(), false);
        vm.$store.state.app.mode = "rule";
        auto.data.icon = "http://icons.example.test/insecure.png";
        await Vue.nextTick();
        assert.equal(view.find(".group-icon").exists(), false);
        auto.data.icon = "data:image/png;base64,YQ==";
        await Vue.nextTick();
        assert.equal(view.get("img.group-icon").attributes("src"), auto.data.icon);
        auto.data.icon = "🍀";
        await Vue.nextTick();
        assert.equal(view.get(".proxy-section-name .group-icon").text(), "🍀");
        vm.$store.state.app.mode = "global";
        await Vue.nextTick();
        assert.equal(view.get(".proxy-item .group-icon").text(), "🍀");
        auto.data.hidden = true;
        await Vue.nextTick();
        assert.equal(view.find(".group-icon").exists(), false);
        assert.deepEqual(errors, []);
        view.unmount();
    }
});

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
