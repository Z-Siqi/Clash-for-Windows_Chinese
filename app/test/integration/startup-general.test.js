"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { mountComponent, Vue } = require("../fixtures/vue-dom");
const { mountState } = require("../fixtures/vue-state");
const { homeProvider } = require("../fixtures/home-workflow");
const Vuex = require("vuex");
const yaml = require("../../main/node_modules/yaml");
const { homePage } = require("../fixtures/home-page");
const { buildStore } = require("../fixtures/renderer-store");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const { createGeneralPage } = require("../../main/src/renderer/features/clash-core/general-page");
const { createGeneralPageWorkflow } = require("../../main/src/renderer/features/clash-core/general-page-workflow");
const { refreshProfile } = require("../../main/src/renderer/entry/refresh-profile");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");

const labels = createTranslator(1);
const Empty = {
    render() {
        return Vue.h("span", this.$slots.default?.());
    }
};
const SwitchView = {
    props: { loading: Boolean, disabled: Boolean },
    render() {
        return Vue.h("button", {
            class: "fixture-switch",
            disabled: this.disabled,
            "data-loading": String(this.loading)
        });
    }
};

function fixture(t, { tun, mixin, hidden = false }) {
    const persisted = new Map(),
        first = buildStore({ home: "virtual", storage: persisted });
    first.store.commit("CHANGE_IS_TUN_ENABLE", { isTun: tun });
    first.store.commit("CHANGE_IS_MIXIN_ENABLE", { isMixin: mixin });
    first.store.commit("SET_IS_SYSTEM_PROXY_ON", { isOn: hidden });
    const { store, connectionStatus, proxyStatus, cache, keys } = buildStore({ home: "virtual", storage: persisted });
    const shows = [],
        proxy = [],
        downloads = [];
    store.commit("SET_CONF_DATA", {
        data: { "mixed-port": 7890, "allow-lan": true, "log-level": "warning", ipv6: true }
    });
    store.commit("SET_SETTINGS_OBJECT", {
        obj: {
            proxyCore: "mihomo",
            hideAfterStartup: hidden,
            legacyTapMode: "mixin",
            mixinType: 0,
            mixinText: "mixin:\n  interface-name: test\n  dns: {enable: true, listen: ':53'}\n"
        }
    });
    store.state.app.profiles = { index: 0, files: [{ time: "local.yml" }] };
    let accept,
        release,
        writes = 0,
        holdTap = false,
        tapStarted,
        resumeTap;
    const entered = new Promise((resolve) => {
            accept = resolve;
        }),
        gate = new Promise((resolve) => {
            release = resolve;
        });
    const tapEntered = new Promise((resolve) => {
            tapStarted = resolve;
        }),
        tapGate = new Promise((resolve) => {
            resumeTap = resolve;
        });
    const api = {
        isReady: () => true,
        getConfig: async () => ({ status: 200, data: store.state.app.confData }),
        getVersion: async () => ({ status: 200, data: { version: "fixture" } }),
        async putConfig() {
            writes++;
            accept();
            await gate;
            return { status: 204 };
        }
    };
    let ready = true,
        probes = 0;
    const page = homePage({
        cache,
        keys,
        getWlanInterfaces: async () => {
            throw Error("No WLAN");
        },
        downloadProfile: async ({ time }) => {
            downloads.push(time);
            return { success: true };
        },
        cron: require("../../main/src/shared/core/time/cron-match").CronSchedule,
        moment: (time) => new Date(time),
        connectionStatus,
        proxyStatus,
        getLanguage: () => labels,
        runtimeProcess: { platform: "win32", arch: "x64" },
        isWindows: () => true,
        isLinux: () => false,
        refreshRendererProfile: refreshProfile,
        profileFiles: { readProfile: async () => "rules: []\n" },
        profileNetworkEffects: { hasTap: async () => true },
        startPacServer: async () => ({ port: 1234 }),
        createTunRuntime: () => ({
            killSpawned: async () => {},
            async spawnTun2socks() {
                tapStarted();
                if (holdTap) await tapGate;
                return { pid: 42 };
            }
        }),
        createClashCoreRuntime: () => ({
            start: async () => ({}),
            stop: async () => {},
            async getStatus() {
                probes++;
                return { connected: ready, mixedPort: ready ? 7890 : -1 };
            }
        }),
        electron: {
            shell: {},
            ipcRenderer: {
                send() {},
                on() {},
                async invoke(channel, operation, name) {
                    if (operation === "show") shows.push(channel);
                    if (channel === "app" && operation === "getPath")
                        return name === "home" ? "virtual" : path.join("virtual", "cfw");
                    if (channel === "app" && operation === "getRuntimeInfo")
                        return { portableDataExists: false, release: "10" };
                    return channel === "app" && operation === "isPackaged";
                }
            }
        }
    });
    const homeHarness = mountState(
        {
            data: page.data,
            computed: { ...page.computed, settings: () => store.state.app.settings, clashApi: () => api },
            watch: { clashStatus: page.watch.clashStatus },
            methods: {
                ...page.methods,
                createConfigurationRuntime: () => ({ randomizePorts: async () => {} }),
                async initConfigFolder() {},
                async loadConfData() {},
                loadSettings() {},
                initProfilesFolder() {},
                loadProfiles() {},
                async detectInterfaceName() {},
                startUserProcesses() {},
                async checkForUpdate() {}
            }
        },
        {
            store,
            globals: {
                $router: { replace: async () => {} },
                $setSystemProxy: async (value) => {
                    proxy.push(value);
                    return true;
                }
            }
        }
    );
    const { vm: home } = homeHarness;
    const workflow = createGeneralPageWorkflow({
        getLanguage: () => labels,
        path,
        yaml,
        moment: () => ({ format: () => "today" }),
        electron: { ipcRenderer: { invoke: async () => "fixture" } },
        cache: { get() {} },
        keys: {},
        getNetworkInterfaces: () => [],
        platform: { isWindows: () => true, isMacOS: () => false, isLinux: () => false },
        connectedStatus: connectionStatus.CONNECTED,
        service: {
            needUpdate: async () => false,
            inspect: async () => ({ installed: true }),
            coreState: async () => ({ managed: !home.coreRestorePending })
        },
        getTapInstalled: async () => false,
        firewall: { status: async () => false },
        utilities: {},
        coreConfigRepository: { metadata: async () => ({ geoipModifiedAt: 0 }) },
        schedule: (callback) => callback()
    });
    const general = createGeneralPage({
        defineComponent,
        Vuex,
        getLanguage: () => labels,
        version: "fixture",
        workflow,
        components: {
            SelectView: Empty,
            SwitchView,
            SimpleInput: Empty,
            EscCapture: Empty,
            InfoIcon: Empty,
            Hint: Empty
        },
        platform: {},
        shell: {},
        fs: {},
        yaml,
        utilities: {},
        scheduler: { add() {}, stop() {} }
    });
    const viewHarness = mountComponent(
        {
            ...general,
            mounted: undefined,
            computed: {
                ...general.computed,
                settings: () => store.state.app.settings,
                clashApi: () => api,
                isWindows: () => true,
                isMacOS: () => false,
                isLinux: () => false
            }
        },
        { store, provide: homeProvider(home) }
    );
    t.after(() => {
        release();
        resumeTap();
        viewHarness.unmount();
        homeHarness.unmount();
    });
    return {
        home,
        shows,
        proxy,
        downloads,
        view: viewHarness.vm,
        element: viewHarness.element,
        store,
        connectionStatus,
        entered,
        release,
        workflow,
        page,
        get writes() {
            return writes;
        },
        get probes() {
            return probes;
        },
        respond(value) {
            ready = value;
        },
        tapEntered,
        resumeTap,
        delayTap() {
            holdTap = true;
        }
    };
}

for (const failingStage of ["initialize", "load"]) {
    test(`profile ${failingStage} failure leaves base Core connected and offers a recovery state`, async (t) => {
        const h = fixture(t, { tun: false, mixin: false });
        t.mock.method(global, "setTimeout", () => ({}));
        t.mock.method(global, "setInterval", () => ({}));
        const failure = Object.assign(Error("private diagnostic"), { code: "CFW_PROFILES_READ_PERMISSION" });
        h.store.state.app.profiles = { files: [], index: -1 };
        if (failingStage === "initialize")
            h.home.initProfilesFolder = async () => {
                assert.equal(h.store.state.app.clashStatus, h.connectionStatus.CONNECTED);
                throw failure;
            };
        else
            h.home.loadProfiles = () => {
                throw failure;
            };
        h.release();
        await h.page.beforeMount.call(h.home);
        assert.equal(h.store.state.app.clashStatus, h.connectionStatus.CONNECTED);
        assert.deepEqual(h.store.state.app.profilesRecovery, { code: failure.code, unavailable: true });
        assert.equal(h.home.isInitializing, false);
        assert.equal(h.writes, 0);
        assert.equal(
            h.store.state.app.errors.some((error) => String(error).includes("private diagnostic")),
            false
        );
        assert.equal(h.view.coreErrorVisible, false);
    });
}

for (const saved of [
    { tun: true, mixin: false },
    { tun: false, mixin: true },
    { tun: true, mixin: true },
    { tun: false, mixin: false }
]) {
    test(`General remains visible while restoring saved TUN=${saved.tun}, Mixin=${saved.mixin}`, async (t) => {
        const h = fixture(t, saved);
        await h.view.setupComponent();
        assert.equal(h.view.port, 7890, "show saved settings before the controller responds");
        assert.equal(h.view.isAllowLan, true);
        const assertPending = () => {
            assert.equal(
                h.element.querySelector(".main-general-view > .content")?.getAttribute("inert"),
                "",
                "show settings while retaining the startup edit barrier"
            );
            assert.equal(h.element.querySelector("#error-view-main"), null);
            const switches = Array.from(h.element.querySelectorAll(".fixture-switch"));
            assert.deepEqual(
                switches.slice(2, 4).map((node) => node.dataset.loading === "true"),
                [saved.tun, saved.mixin]
            );
            assert.ok(switches.slice(2, 4).every((node) => node.disabled));
            assert.equal(h.home.proxyBusy, true, "presentation must not release the startup operation lock");
        };
        assertPending();
        h.store.commit("SET_CLASH_STATUS", { status: h.connectionStatus.CONNECTED });
        const applying = h.home.applyStartupProfile();
        await h.entered;
        for (let i = 0; i < 8; i++) {
            await Vue.nextTick();
            assertPending();
        }
        assert.equal(h.writes, 1);
        h.release();
        assert.equal((await applying).success, true);
        await h.home.finishStartup();
        await Vue.nextTick();
        assert.equal(h.view.tunLoading, false);
        assert.equal(h.view.mixinLoading, false);
        assert.equal(h.home.proxyBusy, false);
        assert.equal(h.writes, 1, "startup status must not enqueue another profile reload");
    });
}

test("General exposes a genuine startup failure after the startup operation settles", async (t) => {
    const h = fixture(t, { tun: true, mixin: true });
    await h.home.finishStartup();
    await Vue.nextTick();
    assert.equal(h.home.proxyBusy, false);
    assert.equal(h.view.tunLoading, false);
    assert.equal(h.view.mixinLoading, false);
    assert.ok(h.element.querySelector("#error-view-main"));
});

test("saved :53 Mixin keeps only its switch pending until Windows TAP startup finishes after core acceptance", async (t) => {
    const h = fixture(t, { tun: false, mixin: true });
    h.delayTap();
    h.store.commit("SET_CLASH_STATUS", { status: h.connectionStatus.CONNECTED });
    const applying = h.home.applyStartupProfile();
    await h.entered;
    h.release();
    await h.tapEntered;
    await Vue.nextTick();
    assert.equal(h.view.tunLoading, false);
    assert.equal(h.view.mixinLoading, true);
    assert.equal(h.home.coreStatusPending, true);
    assert.equal(h.view.coreErrorVisible, false);
    assert.ok(h.element.querySelector(".main-general-view > .content"));
    h.resumeTap();
    assert.equal((await applying).success, true);
    await h.home.finishStartup();
    await Vue.nextTick();
    assert.equal(h.view.mixinLoading, false);
    assert.equal(h.home.tun2socks.pid, 42);
    assert.equal(h.writes, 1);
});

test("the full startup hook keeps General visible through a slow saved proxy restore without polling it as disconnected", async (t) => {
    const h = fixture(t, { tun: true, mixin: true });
    let poll;
    t.mock.method(global, "setTimeout", () => ({}));
    t.mock.method(global, "setInterval", (callback, delay) => {
        if (delay === 3000) poll = callback;
        return {};
    });
    const startup = h.page.beforeMount.call(h.home);
    await h.entered;
    assert.equal(h.store.state.app.clashStatus, h.connectionStatus.CONNECTED, "the startup owner publishes readiness");
    h.respond(false);
    const probes = h.probes;
    for (let i = 0; i < 10; i++) await poll();
    assert.equal(h.probes, probes);
    assert.equal(h.store.state.app.clashStatus, h.connectionStatus.CONNECTED);
    assert.equal(h.view.tunLoading, true);
    assert.equal(h.view.mixinLoading, true);
    assert.ok(h.element.querySelector(".main-general-view > .content"));
    h.respond(true);
    h.release();
    await startup;
    await Vue.nextTick();
    assert.equal(h.home.proxyBusy, false);
    assert.equal(h.writes, 1);
    assert.equal(h.view.coreErrorVisible, false);
    assert.equal(h.store.state.app.errors.length, 0);
});

test("hidden launch restores saved network settings and runs cron without opening Profiles", async (t) => {
    const h = fixture(t, { tun: true, mixin: true, hidden: true });
    let tick;
    t.mock.method(global, "setTimeout", () => ({}));
    t.mock.method(global, "setInterval", (callback, delay) => {
        if (delay === 60000) tick = callback;
        return {};
    });
    assert.equal(h.element.querySelectorAll(".cfw-status-loading[role=status]").length, 3);
    const startup = h.page.beforeMount.call(h.home);
    await h.entered;
    assert.deepEqual(h.shows, []);
    assert.deepEqual(h.proxy, [true]);
    assert.equal(h.view.serviceChecking, true);
    assert.equal(h.element.textContent.includes(labels.serviceCoreUnconfirmed()), false);
    h.release();
    await startup;
    await new Promise(setImmediate);
    assert.equal(h.view.serviceChecking, false);
    assert.equal(h.view.serviceModeColor, "#41b883");
    assert.equal(h.element.textContent.includes(labels.serviceCoreManaged()), false);
    assert.ok(h.element.querySelector('[role="img"][aria-label="' + labels.serviceCoreManaged() + '"]'));
    h.view.serviceNeedUpdate = true;
    assert.equal(h.view.serviceModeColor, "#d28a13");
    assert.ok(h.view.serviceModeText.includes(labels.update()));
    assert.equal(h.element.querySelectorAll(".cfw-status-loading[role=status]").length, 0);
    assert.equal(h.store.state.app.currentProfilePayload.tun.enable, true);
    assert.equal(h.home.isWindowShow, false);
    assert.equal(h.writes, 1);
    Object.assign(h.home.profiles.files[0], { url: "https://fixture.test/one", cron: "* * * * *" });
    tick();
    await new Promise(setImmediate);
    assert.deepEqual(h.downloads, ["local.yml"]);
    assert.equal(h.writes, 2);
    assert.deepEqual(h.store.state.app.errors, []);
});

test("the full startup hook releases switch progress and exposes an actual readiness timeout", async (t) => {
    const h = fixture(t, { tun: true, mixin: false });
    t.mock.method(global, "setTimeout", () => ({}));
    t.mock.method(global, "setInterval", () => ({}));
    h.home.waitForCoreReady = async () => false;
    await h.page.beforeMount.call(h.home);
    await Vue.nextTick();
    assert.equal(h.writes, 0);
    assert.equal(h.view.tunLoading, false);
    assert.equal(h.view.mixinLoading, false);
    assert.equal(h.view.coreErrorVisible, true);
    assert.ok(h.store.state.app.errors.includes(labels.clashCoreFailedStartup()));
});
