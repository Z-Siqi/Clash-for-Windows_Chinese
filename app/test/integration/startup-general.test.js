"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { mountComponent, Vue } = require("../fixtures/vue-dom");
const { mountState } = require("../fixtures/vue-state");
const { homeProvider } = require("../fixtures/home-workflow");
const Vuex = require("vuex");
const yaml = require("../../main/node_modules/yaml");
const { createHash } = require("node:crypto");
const { homePage } = require("../fixtures/home-page");
const { buildStore } = require("../fixtures/renderer-store");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const { createGeneralPage } = require("../../main/src/renderer/features/clash-core/general-page");
const {
    refreshProfile,
    invalidateProfileRefresh,
    verifyProfileSource
} = require("../../main/src/renderer/entry/refresh-profile");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");

const labels = createTranslator(1);
function receipt(time, source) {
    const expected = createHash("sha256").update(source).digest("hex");
    return { success: true, targetTime: time, matchesDownload: (digest) => digest === expected };
}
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

function fixture(
    t,
    { tun, mixin, hidden = false, root = "virtual", fileSystem = fs, readProfile = async () => "rules: []\n", wifi }
) {
    const persisted = new Map(),
        first = buildStore({ home: "virtual", storage: persisted });
    first.store.commit("CHANGE_IS_TUN_ENABLE", { isTun: tun });
    first.store.commit("CHANGE_IS_MIXIN_ENABLE", { isMixin: mixin });
    first.store.commit("SET_IS_SYSTEM_PROXY_ON", { isOn: hidden });
    const { store, connectionStatus, proxyStatus, cache, keys } = buildStore({
        home: root,
        storage: persisted,
        fileSystem
    });
    const shows = [],
        proxy = [],
        shortcuts = [],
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
    const submissions = [];
    const api = {
        isReady: () => true,
        getConfig: async () => ({ status: 200, data: store.state.app.confData }),
        getVersion: async () => ({ status: 200, data: { version: "fixture" } }),
        async putConfig({ payload }) {
            submissions.push(yaml.parse(payload).rules?.[0]);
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
        mousetrap: { bind: (keys) => shortcuts.push(keys), unbind() {} },
        getWlanInterfaces: async () => {
            if (wifi) return [{ SSID: "fixture" }];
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
        invalidateRendererProfile: invalidateProfileRefresh,
        verifyProfileSource,
        profileFiles: {
            readProfile,
            ...(wifi ? { loadAsync: async () => JSON.parse(JSON.stringify(store.state.app.profiles)) } : {})
        },
        ...(wifi ? { runMixin: wifi.runMixin } : {}),
        profileNetworkEffects: { hasTap: async () => true },
        startPacServer: async () => ({ port: 1234 }),
        createTunRuntime: () => ({
            killSpawned: async () => {},
            async spawnTun2socks({ adopt }) {
                tapStarted();
                if (holdTap) await tapGate;
                const handle = { pid: 42 };
                adopt(handle);
                return handle;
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
                        return name === "home" ? root : path.join(root, "cfw");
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
            watch: { clashStatus: page.watch.clashStatus, ...(wifi ? { isTunEnable: page.watch.isTunEnable } : {}) },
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
                $getTrayIcon: () => "test",
                $router: { replace: async () => {} },
                $setSystemProxy: async (value) => {
                    proxy.push(value);
                    return true;
                }
            }
        }
    );
    const { vm: home } = homeHarness;
    const general = createGeneralPage({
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
        schedule: (callback) => callback(),
        defineComponent,
        Vuex,
        version: "fixture",
        components: {
            SelectView: Empty,
            SwitchView,
            SimpleInput: Empty,
            EscCapture: Empty,
            InfoIcon: Empty,
            Hint: Empty
        },
        scheduler: { add() {}, stop() {} }
    });
    const viewHarness = mountComponent(
        {
            ...general,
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
        submissions,
        shortcuts,
        shows,
        proxy,
        downloads,
        persisted,
        view: viewHarness.vm,
        element: viewHarness.element,
        store,
        connectionStatus,
        entered,
        release,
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

test("a Wi-Fi rule arriving during the startup PUT follows only a successful stable profile once", async (t) => {
    for (const scenario of [
        "turn off",
        "turn on",
        "same",
        "lost",
        "rejected",
        "script",
        "edited",
        "manual",
        "off refused",
        "off lost",
        "on lost",
        "second change"
    ]) {
        await t.test(scenario, async (t) => {
            let scripts = 0;
            let source = "rules: []\n";
            const enabled = scenario !== "turn on" && scenario !== "on lost";
            const h = fixture(t, {
                tun: enabled,
                mixin: scenario === "script",
                readProfile: async () => source,
                wifi: {
                    runMixin: ({ content }) => {
                        scripts++;
                        return content;
                    }
                }
            });
            const desired = scenario === "same" ? enabled : !enabled;
            Object.assign(h.store.state.app.settings, {
                ssidStrategyText: `strategy:\n  fixture:\n    tun: ${desired}\n`,
                ...(scenario === "script" ? { mixinType: 1, mixinCode: "fixture" } : {})
            });
            h.store.commit("SET_CLASH_STATUS", { status: h.connectionStatus.CONNECTED });
            const sent = [];
            const api = h.home.clashApi;
            let probes = 0;
            if (scenario === "on lost")
                api.getConfig = async () => {
                    probes++;
                    return { status: 200, data: { tun: { enable: sent.at(-1) } } };
                };
            api.getConnections = async () => ({ status: 200, data: { connections: null } });
            const put = api.putConfig;
            api.putConfig = async (request) => {
                sent.push(!!yaml.parse(request.payload).tun?.enable);
                const result = await put(request);
                if (
                    (sent.length === 1 && scenario === "lost") ||
                    (sent.length === 2 && ["off lost", "on lost"].includes(scenario))
                )
                    throw Error("connection closed");
                if ((sent.length === 1 && scenario === "rejected") || (sent.length === 2 && scenario === "off refused"))
                    return { status: 400 };
                if (sent.length === 2 && scenario === "second change")
                    h.store.commit("CHANGE_IS_TUN_ENABLE", { isTun: true });
                return result;
            };
            const applying = h.home.applyStartupProfile();
            await Promise.race([applying, h.entered]);
            assert.deepEqual(sent, [enabled]);
            if (scenario === "manual") h.store.commit("CHANGE_IS_TUN_ENABLE", { isTun: desired });
            else await h.home.setSSIDOptions();
            if (scenario === "edited") source = "# edited\nrules: []\n";
            assert.equal(h.home.isTunEnable, desired);
            await Vue.nextTick();
            h.release();
            await applying;
            await h.home.finishStartup();
            await Vue.nextTick();
            const corrected = ["turn off", "turn on", "on lost", "off lost", "off refused", "second change"].includes(
                scenario
            );
            assert.deepEqual(sent, corrected ? [enabled, desired] : [enabled]);
            assert.equal(scripts, Number(scenario === "script"));
            const status = h.home.profileActivation;
            if (["lost", "off lost", "on lost", "edited"].includes(scenario)) assert.equal(status.phase, "unknown");
            else if (["rejected", "off refused"].includes(scenario)) assert.match(status.message, /400/);
            else assert.equal(status.phase, "applied");
            if (["script", "off refused", "second change"].includes(scenario)) {
                assert.match(h.view.tunNotice, /Wi-Fi/);
                assert.doesNotMatch(h.view.tunNotice, /Mixin|configuration/);
            }
            if (scenario === "on lost") {
                await h.home.refreshProfile({ network: true });
                assert.deepEqual(sent, [false, true]);
                assert.equal(h.home.isTunEnable, true);
                assert.equal(h.store.state.app.matchedSSID, "fixture");
                let key;
                h.home.rebindShortcut = (_shortcut, _old, action) => {
                    key = action;
                };
                h.page.watch["settings.shortcutTun"].call(h.home, "key", "");
                const before = probes;
                await key();
                assert.deepEqual(sent, [false, true, false]);
                assert.ok(probes >= before + 2);
                assert.equal(h.home.profileActivation.phase, "applied");
                assert.equal(h.home.isTunEnable, false);
                assert.equal(buildStore({ home: "virtual", storage: h.persisted }).store.state.app.isTunEnable, false);
            }
            assert.equal(h.home.profileApplyCount, 0);
            assert.equal(h.store.state.app.profiles.index, 0);
        });
    }
});

test("a download during the first profile application cannot retire startup or validate stale contents", async (t) => {
    const { profilePage } = require("../fixtures/profile-pages");
    const { createHomeDesktopSession } = require("../../main/src/renderer/features/home/desktop-session-adapter");
    const { homePageDependencies } = require("../fixtures/home-page");
    for (const action of ["manual", "panel", "protocol"])
        for (const stage of ["read", "put", "same", "other"])
            await t.test(`${action} / ${stage}`, async (t) => {
                const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-first-download-"));
                t.after(() => fs.rmSync(root, { recursive: true, force: true }));
                const time = "first.yaml",
                    url = "https://fixture.test/first",
                    file = path.join(root, time);
                fs.writeFileSync(file, "rules: ['MATCH,DIRECT']\n");
                let started,
                    resume,
                    background = 0;
                const reading = new Promise((resolve) => {
                        started = resolve;
                    }),
                    gate = new Promise((resolve) => {
                        resume = resolve;
                    });
                const h = fixture(t, {
                    tun: false,
                    mixin: false,
                    root,
                    readProfile: async () => {
                        started();
                        if (stage === "read") await gate;
                        return fs.promises.readFile(file, "utf8");
                    }
                });
                const target = stage === "other" ? "other.yaml" : time;
                h.store.state.app.profiles = {
                    index: 0,
                    files: [
                        { time, url },
                        { time: "other.yaml", url: "https://fixture.test/other" }
                    ]
                };
                t.mock.method(global, "setTimeout", () => ({}));
                t.mock.method(global, "setInterval", () => ({}));
                h.home.startUserProcesses = () => {
                    background++;
                };
                const downloadProfile = async () => {
                    if (stage !== "same") fs.writeFileSync(path.join(root, target), "rules: ['MATCH,REJECT']\n");
                    return {
                        ...receipt(target, fs.readFileSync(path.join(root, target), "utf8")),
                        targetIndex: target === time ? 0 : 1
                    };
                };
                const dialogs = [];
                const page = profilePage({ store: h.store, parent: h.home, downloadProfile, dialogs });
                const notices = [];
                const desktop = createHomeDesktopSession(
                    h.home,
                    homePageDependencies({
                        downloadProfile,
                        getLanguage: () => labels,
                        notify: (_title, message) => notices.push(message)
                    })
                );
                const startup = h.page.beforeMount.call(h.home);
                await (stage === "read" ? reading : h.entered);
                assert.equal(h.home.proxyBusy, true);
                assert.equal(h.home.profileActivation.pendingTime, time);
                const current = page.profiles[target === time ? 0 : 1];
                const downloading =
                    action === "manual"
                        ? page.updateSubscription(current)
                        : action === "panel"
                          ? page.updateConfig({ url: current.url, selectAfterUpdated: true })
                          : desktop.open([`clash://install-config?url=${encodeURIComponent(current.url)}`]);
                await new Promise(setImmediate);
                if (stage !== "other") assert.deepEqual(notices, []);
                resume();
                h.release();
                await Promise.all([startup, downloading]);
                assert.equal(background, 1);
                assert.equal(h.home.isInitializing, false);
                assert.equal(h.home.profileApplyCount, 0);
                assert.equal(h.home.profileActivation.phase, stage === "put" ? "unknown" : "applied");
                assert.equal(h.home.profileActivation.pendingTime, undefined);
                assert.equal(h.writes, 1);
                assert.deepEqual(h.submissions, [stage === "read" ? "MATCH,REJECT" : "MATCH,DIRECT"]);
                assert.deepEqual(dialogs, []);
                assert.equal(h.home.profiles.index, 0);
                if (stage === "put")
                    assert.equal(
                        h.home.profileActivation.message,
                        action === "protocol"
                            ? [labels.profileDownloadIncomplete(), labels.profileFileChanged()].join("\n")
                            : labels.profileFileChanged()
                    );
                const applied = stage === "same" || stage === "read";
                if (action === "protocol")
                    assert.deepEqual(notices, [
                        applied ? labels.profileDownloaded() : labels.profileDownloadIncomplete()
                    ]);
                else if (action === "panel" || stage !== "other")
                    assert.equal(page.downloadNotice, applied ? "" : "incomplete");
            });
});

test("startup feedback belongs to the file that was actually written by each download", async (t) => {
    const { profilePage } = require("../fixtures/profile-pages");
    const { createHomeDesktopSession } = require("../../main/src/renderer/features/home/desktop-session-adapter");
    const { homePageDependencies } = require("../fixtures/home-page");
    for (const change of ["manual", "panel", "external", "missing", "original"])
        await t.test(change, async (t) => {
            const time = "first.yaml",
                url = "https://fixture.test/start";
            let source = "rules: ['MATCH,DIRECT']\n",
                read,
                resume;
            const reading = new Promise((resolve) => {
                    read = resolve;
                }),
                gate = new Promise((resolve) => {
                    resume = resolve;
                });
            const h = fixture(t, {
                tun: false,
                mixin: false,
                readProfile: async () => {
                    read();
                    await gate;
                    return source;
                }
            });
            h.store.state.app.profiles = { index: 0, files: [{ time, url }] };
            t.mock.method(global, "setTimeout", () => ({}));
            t.mock.method(global, "setInterval", () => ({}));
            const notices = [];
            const desktop = createHomeDesktopSession(
                h.home,
                homePageDependencies({
                    getLanguage: () => labels,
                    notify: (_title, message) => notices.push(message),
                    downloadProfile: async () =>
                        change === "missing" ? { success: true, targetTime: time } : receipt(time, source)
                })
            );
            const page = profilePage({
                store: h.store,
                parent: h.home,
                downloadProfile: async () => receipt(time, source)
            });
            const startup = h.page.beforeMount.call(h.home);
            await reading;
            const first = desktop.open(["clash://install-config?url=" + encodeURIComponent(url)]);
            await new Promise(setImmediate);
            const replaced = !["missing", "original"].includes(change);
            if (replaced) source = "rules: ['MATCH,REJECT']\n";
            const second =
                change === "manual"
                    ? page.updateSubscription(page.profiles[0])
                    : change === "panel"
                      ? page.updateConfig({ url, selectAfterUpdated: true })
                      : undefined;
            await new Promise(setImmediate);
            resume();
            h.release();
            await Promise.all([startup, first, second]);
            assert.deepEqual(h.submissions, [replaced ? "MATCH,REJECT" : "MATCH,DIRECT"]);
            assert.deepEqual(notices, [
                change === "original" ? labels.profileDownloaded() : labels.profileDownloadIncomplete()
            ]);
            if (second) {
                assert.equal(await second, true);
                assert.equal(page.downloadNotice, "");
                assert.ok(!h.home.profileActivation.message?.includes(labels.profileDownloadIncomplete()));
            }
        });
});

test("late download replies cannot run the wrong body after startup or a newer manual action", async (t) => {
    const { profilePage } = require("../fixtures/profile-pages");
    const { createHomeDesktopSession } = require("../../main/src/renderer/features/home/desktop-session-adapter");
    const { homePageDependencies } = require("../fixtures/home-page");
    const { ProfilePreparation } = require("../../main/src/renderer/features/profiles/prepare-profile");
    const { createHomeProfileUpdater } = require("../../main/src/renderer/features/home/profile-update-adapter");
    for (const action of ["manual", "panel", "protocol", "scheduled"])
        for (const phase of action === "scheduled"
            ? ["external", "newer", "normal"]
            : ["boot", "external", "newer", "normal"])
            await t.test(action + " / " + phase, async (t) => {
                const time = "first.yaml",
                    url = "https://fixture.test/start";
                let source = "rules: ['MATCH,DIRECT']\n",
                    read,
                    resume,
                    resolve;
                const reading = new Promise((done) => {
                        read = done;
                    }),
                    gate = new Promise((done) => {
                        resume = done;
                    }),
                    held = new Promise((done) => {
                        resolve = done;
                    });
                const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-late-result-"));
                t.after(() => fs.rmSync(root, { recursive: true, force: true }));
                const h = fixture(t, {
                    root,
                    tun: false,
                    mixin: false,
                    readProfile: async () => {
                        read();
                        await gate;
                        return source;
                    }
                });
                h.store.state.app.profiles = { index: 0, files: [{ time, url, interval: 1 }] };
                t.mock.method(global, "setTimeout", () => ({}));
                t.mock.method(global, "setInterval", () => ({}));
                const prepare = t.mock.method(ProfilePreparation.prototype, "prepare");
                const notices = [],
                    dialogs = [];
                const desktop = createHomeDesktopSession(
                    h.home,
                    homePageDependencies({
                        getLanguage: () => labels,
                        notify: (_title, message) => notices.push(message),
                        downloadProfile: () => held
                    })
                );
                const page = profilePage({ store: h.store, parent: h.home, downloadProfile: () => held, dialogs });
                const scheduled = createHomeProfileUpdater(h.home, {
                    schedule: { expired: () => true },
                    profileFiles: { modificationTimes: async () => ({ [time]: 1 }) },
                    downloadProfile: () => held,
                    getLanguage: () => labels,
                    reportFailure: () => assert.fail("no transport error")
                });
                const startup = h.page.beforeMount.call(h.home);
                await reading;
                const directory = path.resolve(h.home.profilesPath);
                assert.ok(directory.startsWith(root + path.sep));
                fs.mkdirSync(directory, { recursive: true });
                fs.writeFileSync(
                    path.join(directory, "list.yml"),
                    yaml.stringify({ index: 0, files: [{ time, url, interval: 1 }] })
                );
                if (phase !== "boot") {
                    resume();
                    h.release();
                    await startup;
                }
                const first =
                    action === "manual"
                        ? page.updateSubscription(page.profiles[0])
                        : action === "panel"
                          ? page.updateConfig({ url, selectAfterUpdated: true })
                          : action === "scheduled"
                            ? scheduled.update()
                            : desktop.open(["clash://install-config?url=" + encodeURIComponent(url)]);
                await new Promise(setImmediate);
                const previous = receipt(time, source);
                source = phase === "normal" ? source : "rules: ['MATCH,REJECT']\n";
                if (phase === "boot") {
                    resume();
                    h.release();
                    await startup;
                }
                if (phase === "newer") {
                    const newer = profilePage({
                        store: h.store,
                        parent: h.home,
                        downloadProfile: async () => receipt(time, source)
                    });
                    assert.equal(await newer.updateConfig({ url, selectAfterUpdated: true }), true);
                }
                resolve(previous);
                await first;
                const expected =
                    phase === "boot"
                        ? ["MATCH,REJECT"]
                        : phase === "external"
                          ? ["MATCH,DIRECT"]
                          : ["MATCH,DIRECT", phase === "newer" ? "MATCH,REJECT" : "MATCH,DIRECT"];
                assert.deepEqual(h.submissions, expected);
                assert.equal(prepare.mock.callCount(), expected.length);
                assert.deepEqual(dialogs, []);
                if (action === "protocol" && phase !== "newer")
                    assert.deepEqual(notices, [
                        phase === "normal" ? labels.profileDownloaded() : labels.profileDownloadIncomplete()
                    ]);
                if (["manual", "panel"].includes(action) && phase !== "normal") assert.ok(page.downloadNotice);
                if (phase === "newer" || phase === "boot") {
                    assert.equal(h.home.profileActivation.phase, "applied");
                    assert.ok(!h.home.profileActivation.message?.includes(labels.profileDownloadIncomplete()));
                }
            });
});

test("a matching startup card alone cannot certify a failed or replaced download", async (t) => {
    const { profilePage } = require("../fixtures/profile-pages");
    for (const change of ["result", "file", "directory", "revision", "header"])
        await t.test(change, async (t) => {
            let source = "rules: ['MATCH,DIRECT']\n";
            const h = fixture(t, { tun: false, mixin: false, readProfile: async () => source });
            const url = "https://fixture.test/initial",
                time = "first.yaml";
            h.store.state.app.profiles = { index: 0, files: [{ time, url }] };
            t.mock.method(global, "setTimeout", () => ({}));
            t.mock.method(global, "setInterval", () => ({}));
            const original = h.home.refreshProfile;
            h.home.refreshProfile = async (options) => {
                const result = await original(options);
                if (options?.initializing) {
                    assert.equal(h.home.profileActivation.phase, "applied");
                    if (change === "result") return { success: false };
                    if (change === "file") source = "rules: ['MATCH,REJECT']\n";
                    if (change === "directory")
                        h.home.profileActivation = { ...h.home.profileActivation, directory: "elsewhere" };
                    if (change === "revision") h.home.coreRunRevision++;
                    if (change === "header") h.store.state.app.profiles.files[0].headers = "X-Fixture: next";
                }
                return result;
            };
            const page = profilePage({
                store: h.store,
                parent: h.home,
                downloadProfile: async () => ({ ...receipt(time, source), targetIndex: 0 })
            });
            const startup = h.page.beforeMount.call(h.home);
            await h.entered;
            const operation = page.updateSubscription(page.profiles[0]);
            await new Promise(setImmediate);
            h.release();
            await startup;
            assert.equal(await operation, false);
            assert.equal(h.writes, 1);
        });
});

test("a pending startup download settles on failure or teardown without taking ownership of the apply", async (t) => {
    const { profilePage } = require("../fixtures/profile-pages");
    for (const outcome of ["failure", "quit", "unmount"])
        await t.test(outcome, async (t) => {
            const h = fixture(t, { tun: false, mixin: false });
            const url = "https://fixture.test/initial",
                time = "first.yaml";
            h.store.state.app.profiles = { index: 0, files: [{ time, url }] };
            t.mock.method(global, "setTimeout", () => ({}));
            t.mock.method(global, "setInterval", () => ({}));
            if (outcome === "failure") {
                const put = h.home.clashApi.putConfig;
                h.home.clashApi.putConfig = async (request) => {
                    await put(request);
                    return { status: 400 };
                };
            }
            const page = profilePage({
                store: h.store,
                parent: h.home,
                downloadProfile: async () => ({ success: true, targetTime: time, targetIndex: 0 })
            });
            const startup = h.page.beforeMount.call(h.home);
            await h.entered;
            let settled = false;
            const downloaded = page.updateSubscription(page.profiles[0]).then((result) => {
                settled = true;
                return result;
            });
            await new Promise(setImmediate);
            assert.equal(settled, false);
            if (outcome === "failure") h.release();
            else {
                if (outcome === "quit") await h.home.quit();
                else h.page.beforeUnmount.call(h.home);
                await new Promise(setImmediate);
                assert.equal(settled, true);
                h.release();
            }
            assert.equal(await downloaded, false);
            await startup;
            assert.equal(h.writes, 1);
            assert.equal(h.home.profileApplyCount, 0);
            assert.notEqual(h.home.profileActivation?.phase, "applied");
        });
});

for (const index of [0, 1, -1])
    test(`first apply at index ${index} keeps a failed settings write visible while base startup finishes once`, async (t) => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-startup-durable-"));
        t.after(() => fs.rmSync(root, { recursive: true, force: true }));
        let opens = 0,
            background = 0;
        const privateDiagnostic = "settings-fixture-private-path";
        const fileSystem = {
            ...fs,
            promises: {
                ...fs.promises,
                open: async () => {
                    opens++;
                    throw Error(privateDiagnostic);
                }
            }
        };
        const h = fixture(t, { tun: false, mixin: false, root, fileSystem });
        h.store.state.app.profiles = { index, files: [{ time: "a.yaml" }, { time: "b.yaml" }] };
        t.mock.method(global, "setTimeout", () => ({}));
        t.mock.method(global, "setInterval", () => ({}));
        h.home.flushSettings = () => h.store.dispatch("FLUSH_SETTINGS");
        h.home.setSSIDOptions = async () => {
            await assert.rejects(h.store.dispatch("PATCH_SETTINGS", { obj: { language: 0 } }), {
                code: "CFW_SETTINGS_PERSIST_FAILED"
            });
        };
        h.home.startUserProcesses = () => {
            background++;
        };
        h.release();
        await h.page.beforeMount.call(h.home);
        assert.equal(opens, 1);
        assert.equal(h.writes, 0);
        assert.equal(h.home.isInitializing, false);
        assert.equal(h.home.profileApplyCount, 0);
        assert.equal(h.home.profiles.index, index);
        assert.equal(h.store.state.app.clashStatus, h.connectionStatus.CONNECTED);
        assert.equal(background, 1);
        assert.equal(h.home.profileActivation?.message, labels.profileSettingsUnsaved());
        assert.equal(h.home.profileActivation.runningTime, undefined);
        assert.equal(h.home.profileActivation.pendingTime, undefined);
        assert.deepEqual(h.store.state.app.errors, []);
        assert.ok(!JSON.stringify(h.home.profileActivation).includes(privateDiagnostic));
    });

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
    h.home.profiles.files[0].url = "https://fixture.test/one";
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
    // Reusing the same file name for another source does not authorize changing the live profile.
    h.home.profiles.files[0].url = "https://fixture.test/replacement";
    tick();
    await new Promise(setImmediate);
    assert.deepEqual(h.downloads, ["local.yml", "local.yml"]);
    assert.equal(h.writes, 2);
    assert.equal(h.home.profileActivation.phase, "unknown");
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

test("a late first connection finishes startup once in the current Core session", async (t) => {
    for (const kind of ["poll", "restart", "empty refresh", "system", "user selection", "unknown", "closed"])
        await t.test(kind, async (t) => {
            const h = fixture(t, { tun: false, mixin: false, hidden: true });
            const timers = [],
                loaded = [];
            let poll,
                processes = 0;
            t.mock.method(global, "setTimeout", () => ({}));
            t.mock.method(global, "setInterval", (callback, delay) => {
                timers.push(delay);
                if (delay === 3000) poll = callback;
                return {};
            });
            h.store.state.app.profiles = { index: -1, files: [] };
            h.home.startUserProcesses = () => processes++;
            h.home.loadProfiles = () => {
                loaded.push(h.home.profilesPath);
                h.store.state.app.profiles = { index: 0, files: [{ time: "late.yml" }] };
            };
            h.home.waitForCoreReady = async () => false;
            await h.page.beforeMount.call(h.home);
            assert.equal(h.home.proxyBusy, false);
            assert.deepEqual([h.writes, processes, h.shortcuts.length], [0, 0, 0]);
            assert.deepEqual(timers, [3000]);
            const original = h.home.coreRunRevision;
            if (kind === "closed") {
                h.page.beforeUnmount.call(h.home);
                poll();
                await new Promise(setImmediate);
                assert.deepEqual([h.writes, processes, h.shortcuts.length], [0, 0, 0]);
                return;
            }
            const hasChoice = kind === "user selection" || kind === "unknown";
            if (kind === "empty refresh") {
                const result = await h.home.refreshProfile();
                assert.equal(result.coreState, "not-submitted");
                assert.equal(h.home.profileActivation.phase, "failed");
                assert.equal(h.home.profileActivation.runningTime, undefined);
                assert.equal(h.home.proxyBusy, false);
                assert.equal(h.writes, 0);
            }
            if (hasChoice || kind === "restart") {
                h.store.state.app.profiles = { index: 0, files: [{ time: "saved.yml" }, { time: "manual.yml" }] };
                h.home.profileActivation = {
                    phase: kind === "unknown" ? "unknown" : "unsaved",
                    directory: h.home.profilesPath,
                    coreRevision: original,
                    runningTime: kind === "unknown" ? undefined : "manual.yml"
                };
            }
            if (kind === "system") {
                let release;
                const waiting = new Promise((resolve) => {
                    release = resolve;
                });
                const request = h.home.runProxyOperation("system", () => waiting);
                poll();
                await new Promise(setImmediate);
                assert.equal(h.home.clashStatus, h.connectionStatus.CONNECTED);
                assert.deepEqual([h.writes, processes, h.shortcuts.length], [0, 0, 0]);
                release(true);
                assert.equal(await request, true);
            } else if (kind === "restart") {
                h.store.state.app.profilesPath = "replacement";
                h.home.waitForCoreReady = async () => true;
                assert.equal(await h.home.runProxyOperation("core", () => h.home.handlerRestartClash()), true);
            } else poll();
            await new Promise(setImmediate);
            assert.equal(h.home.clashStatus, h.connectionStatus.CONNECTED);
            assert.deepEqual(loaded, hasChoice ? [] : [h.home.profilesPath]);
            assert.equal(h.writes, hasChoice ? 0 : 1);
            if (!hasChoice) {
                assert.equal(h.home.proxyBusy, true);
                const shared = h.home.refreshProfile();
                h.release();
                assert.equal((await shared).success, true);
            }
            await new Promise(setImmediate);
            assert.equal(
                h.home.profileActivation.phase,
                hasChoice ? (kind === "unknown" ? "unknown" : "unsaved") : "applied"
            );
            assert.equal(
                h.home.profileActivation.runningTime,
                hasChoice ? (kind === "unknown" ? undefined : "manual.yml") : "late.yml"
            );
            assert.equal(h.home.proxyBusy, false);
            assert.equal(h.view.coreErrorVisible, false);
            if (kind === "system") assert.deepEqual(h.proxy, [], "never replace the user's recent proxy choice");
            assert.equal(h.home.coreRunRevision, original + Number(kind === "restart"));
            const bindings = h.shortcuts.length;
            assert.ok(bindings > 0);
            poll();
            await h.page.beforeMount.call(h.home);
            await new Promise(setImmediate);
            assert.equal(processes, 1);
            assert.equal(h.shortcuts.length, bindings);
            assert.deepEqual(timers, [3000, 21600000, 60000]);
            assert.equal(h.writes, hasChoice ? 0 : 1);
        });
});
