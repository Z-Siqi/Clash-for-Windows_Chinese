"use strict";

const { mountView } = require("../fixtures/mount-view");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const Vue = require("vue");
const { homePage } = require("../fixtures/home-page");
const { trackProfileRefresh } = require("../../main/src/shared/core/network/profile-refresh-state");
const { createToggle } = require("../../main/src/renderer/features/renderer-ui/components/toggle");
const { render: renderHomePage } = require("../../main/src/renderer/features/home/page.template.html");

function deferred() {
    let resolve, reject;
    const promise = new Promise((done, fail) => {
        resolve = done;
        reject = fail;
    });
    return { promise, resolve, reject };
}

function model(overrides = {}) {
    const calls = [],
        notifications = [];
    const gate = deferred();
    const page = homePage({
        prepareMixin: async () => {},
        notify: (...args) => notifications.push(args),
        refreshRendererProfile(vm) {
            calls.push(vm.isTunEnable);
            const result = calls.length === 1 ? gate.promise : Promise.resolve({ success: true });
            trackProfileRefresh(vm.clashApi, result);
            return result;
        },
        ...overrides
    });
    // Use the production watchers with Vue's actual batched mutation/nextTick order.
    const vmView = mountView({
        render: () => null,
        data: () => ({
            ...page.data(),
            isTunEnable: false,
            isMixinEnable: false,
            isSystemProxyOn: false,
            clashStatus: "connected",
            isLaunching: false,
            isInitializing: false,
            settings: { legacyTapMode: "enabled", tapAllowMulticast: false },
            clashApi: {},
            confData: {}
        }),
        computed: { proxyBusy: page.computed.proxyBusy },
        watch: {
            isTunEnable: page.watch.isTunEnable,
            isMixinEnable: page.watch.isMixinEnable,
            "settings.legacyTapMode": page.watch["settings.legacyTapMode"],
            "settings.tapAllowMulticast": page.watch["settings.tapAllowMulticast"]
        },
        methods: {
            ...page.methods,
            updateTrayIcon() {},
            changeIsTunEnable({ isTun }) {
                this.isTunEnable = isTun;
            },
            changeIsMixinEnable({ isMixin }) {
                this.isMixinEnable = isMixin;
            },
            setIsSystemProxyOn({ isOn }) {
                this.isSystemProxyOn = isOn;
            }
        }
    });
    const vm = vmView.vm;
    return { vm, page, gate, calls, notifications };
}

test("TUN burst clicks share one apply and remain locked through the Vue watcher flush", async () => {
    const h = model();
    const request = h.vm.requestProfileToggle("tun", true);
    assert.equal(h.vm.proxyBusy, true);
    for (let i = 0; i < 100; i++) assert.equal(await h.vm.requestProfileToggle("tun", false), false);
    await Vue.nextTick();
    assert.deepEqual(h.calls, [true]);
    assert.equal(h.vm.profileApplyCount, 1);
    assert.equal(await h.vm.requestSystemProxy(true), false);
    h.gate.resolve({ success: true });
    assert.equal(await request, true);
    assert.equal(h.vm.isTunEnable, true);
    assert.equal(h.vm.proxyBusy, false);
    assert.equal(h.vm.profileApplyCount, 0);
});

test("TUN waits for its watcher settings write instead of observing an earlier successful refresh", async () => {
    for (const failedWrite of [false, true]) {
        const h = model();
        const blocked = deferred(),
            entered = deferred();
        let writes = 0,
            settled = false;
        trackProfileRefresh(h.vm.clashApi, Promise.resolve({ success: true }));
        h.vm.flushSettings = async () => {
            if (++writes === 2) {
                entered.resolve();
                await blocked.promise;
            }
        };
        const operation = h.vm.requestProfileToggle("tun", true).finally(() => {
            settled = true;
        });
        await entered.promise;
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(settled, false);
        assert.equal(h.vm.proxyBusy, true);
        if (failedWrite) blocked.reject(Error("private settings"));
        else {
            blocked.resolve();
            h.gate.resolve({ success: false, coreState: "not-submitted", message: "file unavailable" });
        }
        assert.equal(await operation, false);
        assert.equal(h.vm.isTunEnable, false);
        assert.equal(h.vm.proxyBusy, false);
        assert.equal(h.vm.profileApplyCount, 0);
        assert.deepEqual(h.calls, failedWrite ? [] : [true]);
        assert.equal(h.notifications.length, 1);
        assert.doesNotMatch(JSON.stringify(h.notifications), /private/);
    }
});

test("manual profile selection holds the shared lock through apply and cleanup, then releases on success or failure", async () => {
    const state = model(),
        cleanup = deferred();
    let blockedActions = 0;
    const selecting = state.vm.requestProfileSelection(async () => {
        await state.vm.refreshProfile();
        await cleanup.promise;
        return true;
    });
    assert.equal(state.vm.proxyOperation, "profile");
    for (let index = 0; index < 20; index++)
        assert.equal(await state.vm.requestProfileSelection(() => blockedActions++), false);
    assert.equal(blockedActions, 0);
    assert.equal(await state.vm.requestProfileToggle("tun", true), false);
    state.gate.resolve({ success: true });
    await Vue.nextTick();
    assert.equal(state.vm.proxyBusy, true);
    cleanup.resolve();
    assert.equal(await selecting, true);
    assert.equal(state.vm.proxyBusy, false);
    assert.equal(
        await state.vm.requestProfileSelection(() => {
            throw Error("selection failed");
        }),
        false
    );
    assert.equal(state.vm.proxyBusy, false);
    assert.equal(await state.vm.requestProfileSelection(async () => true), true);
    state.vm.profileApplyCount = 1;
    assert.equal(await state.vm.requestProfileSelection(() => blockedActions++), false);
    assert.equal(blockedActions, 0);
});

test("failed TUN apply restores the saved switch and waits for rollback", async () => {
    const h = model();
    const request = h.vm.requestProfileToggle("tun", true);
    await Vue.nextTick();
    h.gate.resolve({ success: false, message: "core refused the configuration" });
    assert.equal(await request, false);
    assert.equal(h.vm.isTunEnable, false);
    assert.deepEqual(h.calls, [true, false]);
    assert.equal(h.vm.proxyBusy, false);
    assert.match(h.notifications[0][1], /core refused/);
});

test("legacy TAP opt-out shares the operation lock and rolls back a rejected configuration", async () => {
    for (const success of [true, false]) {
        const h = model();
        const request = h.vm.requestProfileToggle("tap", "disabled");
        assert.equal(h.vm.proxyOperation, "tap");
        assert.equal(await h.vm.requestProfileToggle("tun", true), false);
        await Vue.nextTick();
        assert.equal(h.vm.profileApplyCount, 1);
        h.gate.resolve({ success, message: "test rejection" });
        assert.equal(await request, success);
        assert.equal(h.vm.settings.legacyTapMode, success ? "disabled" : "enabled");
        assert.equal(h.vm.proxyBusy, false);
        assert.equal(h.calls.length, success ? 1 : 2);
    }
});

test("initial TAP preference load does not add a startup profile refresh", () => {
    const page = homePage();
    const model = { isLaunching: false, refreshProfile: () => assert.fail("startup owns initial configuration") };
    page.watch["settings.legacyTapMode"].call(model, "mixin", undefined);
    model.isLaunching = true;
    page.watch["settings.legacyTapMode"].call(model, "disabled", "enabled");
});

test("TAP multicast compatibility restarts through the shared operation and rolls back on failure", async () => {
    for (const success of [true, false]) {
        const h = model();
        const request = h.vm.requestProfileToggle("tapMulticast", true);
        assert.equal(h.vm.proxyBusy, true);
        assert.equal(await h.vm.requestProfileToggle("tapMulticast", false), false);
        await Vue.nextTick();
        assert.equal(h.vm.profileApplyCount, 1);
        h.gate.resolve({ success, message: "TAP rejected multicast setting" });
        assert.equal(await request, success);
        assert.equal(h.vm.settings.tapAllowMulticast, success);
        assert.equal(h.calls.length, success ? 1 : 2);
        assert.equal(h.vm.proxyBusy, false);
    }
});

test("resume restores TAP through the profile queue instead of starting an independent process", async () => {
    const page = homePage();
    let refreshes = 0;
    const model = {
        tun2socks: { pid: 123 },
        clashStatus: "connected",
        createClashCoreRuntime: () => ({ getStatus: async () => ({ connected: true }) }),
        async refreshProfile() {
            refreshes++;
        },
        spawnTun2socks() {
            assert.fail("TAP startup belongs to the refresh queue");
        },
        killSpawned() {
            assert.fail("the queued apply owns the existing TAP process");
        }
    };
    page.watch.isAppSuspend.call(model, true);
    await page.watch.isAppSuspend.call(model, false);
    assert.equal(refreshes, 1);
});

test("async mixin validation is guarded before state changes and unlocks on error", async () => {
    const validation = deferred();
    const h = model({ prepareMixin: () => validation.promise });
    const request = h.vm.requestProfileToggle("mixin", true);
    assert.equal(h.vm.proxyBusy, true);
    assert.equal(await h.vm.requestProfileToggle("mixin", true), false);
    validation.reject(Error("invalid mixin"));
    assert.equal(await request, false);
    assert.equal(h.vm.isMixinEnable, false);
    assert.deepEqual(h.calls, []);
    assert.equal(h.vm.proxyBusy, false);
});

test("Mixin failures use an in-app alert even with system notifications disabled, and dismissal unlocks", async () => {
    const h = model({
        prepareMixin: async () => {
            throw Error("invalid Mixin configuration");
        }
    });
    const alert = deferred(),
        opened = deferred();
    let message;
    h.vm.settings.showNotifications = false;
    h.vm.$alert = (options) => {
        message = options;
        opened.resolve();
        return alert.promise;
    };
    const request = h.vm.requestProfileToggle("mixin", true);
    await opened.promise;
    assert.equal(message.title, "mixin");
    assert.equal(message.content, "invalid Mixin configuration");
    assert.deepEqual(h.notifications, []);
    assert.equal(h.vm.isMixinEnable, false);
    alert.reject();
    assert.equal(await request, false);
    assert.equal(h.vm.proxyBusy, false);
});

test("system proxy failures release the shared lock without flipping the displayed state", async () => {
    const h = model();
    const gate = deferred();
    let requests = 0;
    h.vm.$setSystemProxy = () => {
        requests++;
        return gate.promise;
    };
    const first = h.vm.requestSystemProxy(true);
    for (let i = 0; i < 100; i++) await h.vm.requestSystemProxy(false);
    assert.equal(requests, 1);
    gate.reject(Error("proxy command failed"));
    assert.equal(await first, false);
    assert.equal(h.vm.proxyBusy, false);
    assert.equal(h.vm.isSystemProxyOn, false);
});

test("Service Mode blocks proxy changes, background reloads and core restarts", async () => {
    const h = model();
    h.vm.serviceOperation = "applying";
    assert.equal(await h.vm.requestProfileToggle("tun", true), false);
    assert.equal(await h.vm.requestSystemProxy(true), false);
    await h.vm.refreshProfile();
    await h.vm.handlerRestartClash();
    assert.deepEqual(h.calls, []);
    assert.equal(h.vm.isTunEnable, false);
});

test("interface detection inside a profile apply cannot enqueue a second reload", () => {
    const h = model();
    h.vm.profileApplyCount = 1;
    h.vm.isDetectingProfileInterface = true;
    h.page.watch.finalInterfaceName.call(h.vm, "test-adapter");
    assert.deepEqual(h.calls, []);
});

test("an external interface change during core apply still queues the new configuration", async () => {
    const h = model();
    h.vm.profileApplyCount = 1;
    h.page.watch.finalInterfaceName.call(h.vm, "new-adapter");
    assert.equal(h.calls.length, 1);
    h.gate.resolve({ success: true });
    await Vue.nextTick();
});

test("a synchronous refresh failure cannot leave the proxy controls permanently busy", async () => {
    let attempts = 0;
    const h = model({
        refreshRendererProfile() {
            attempts++;
            throw Error("refresh unavailable");
        }
    });
    const result = await h.vm.refreshProfile();
    assert.equal(attempts, 1);
    assert.deepEqual(result, { success: false, coreState: "unknown", message: "profileCoreUnknown" });
    assert.equal(h.vm.profileActivation.phase, "unknown");
    assert.doesNotMatch(JSON.stringify([result, h.vm.profileActivation, h.notifications]), /refresh unavailable/);
    assert.equal(h.vm.profileApplyCount, 0);
    assert.equal(h.vm.proxyBusy, false);
});

test("TUN and Mixin shortcuts request one shared toggle instead of a second reload", async () => {
    for (const kind of ["tun", "mixin"]) {
        const h = model();
        let callback;
        const context = {
            isTunEnable: false,
            isMixinEnable: false,
            rebindShortcut(_next, _old, action) {
                callback = action;
            },
            requestProfileToggle: h.vm.requestProfileToggle
        };
        h.page.watch[kind === "tun" ? "settings.shortcutTun" : "settings.shortcutMixin"].call(context, "key", "old");
        const request = callback();
        // Mixin preparation resolves before the switch mutation schedules its watcher.
        await new Promise(setImmediate);
        assert.equal(h.calls.length, 1);
        h.gate.resolve({ success: true });
        await request;
    }
});

test("toggle displays an animated busy indicator and cannot emit changes while blocked", () => {
    for (const propsData of [{ loading: true }, { disabled: true }]) {
        const vmView = mountView(createToggle(), { props: { on: true, ...propsData } });
        const vm = vmView.vm;
        for (let i = 0; i < 100; i++) vm.handleClick();
        assert.equal(vmView.emitted("change"), undefined);
        assert.equal(vmView.attributes("aria-disabled"), "true");
        if (propsData.loading) assert.ok(vmView.find(".cfw-operation-spinner").exists());
    }
});

test("loading switches keep their dot in the target position and restore normal rendering afterwards", async () => {
    for (const target of [true, false]) {
        const vmView = mountView(createToggle(), { props: { on: !target, loading: true, pendingOn: target } });
        const vm = vmView.vm;
        assert.equal(vm.displayedOn, target);
        assert.ok(vmView.classes().includes("cfw-toggle-pending"));
        assert.ok(vmView.find(target ? ".tint-left" : ".tint-right").exists());
        assert.ok(vmView.find(".cfw-toggle-spinner").exists());
        await vmView.setProps({ loading: false });
        assert.equal(vm.displayedOn, !target);
    }
});

test("routing changes share the proxy lock and a rejected tray request acknowledges its own request id", async () => {
    let release;
    const messages = [];
    const h = model({
        electron: { ipcRenderer: { send: (...args) => messages.push(args), invoke() {}, on() {} }, shell: {} }
    });
    h.vm.setMode = () =>
        new Promise((resolve) => {
            release = resolve;
        });
    const pending = h.vm.requestRoutingMode("global", 7);
    assert.equal(h.vm.proxyBusy, true);
    assert.equal(h.vm.proxyTarget, "global");
    assert.equal(await h.vm.requestProfileToggle("tun", true, 8), false);
    assert.ok(
        messages.some(([channel, state]) => channel === "proxy-operation-state" && state.busy && state.requestId === 8)
    );
    release(true);
    assert.equal(await pending, true);
    assert.equal(h.vm.proxyBusy, false);
    assert.ok(
        messages.some(([channel, state]) => channel === "proxy-operation-state" && !state.busy && state.requestId === 7)
    );
});

test("routing mode alerts for the current failure only, including during settings flush and preference save", async () => {
    for (const reason of ["current", "revision", "core", "directory", "url", "flush", "save"]) {
        const h = model();
        const request = deferred();
        const saving = deferred();
        let sent = 0;
        h.vm.profiles = { index: 0, files: [{ time: "a.yaml", url: "" }] };
        h.vm.profilesPath = "A";
        h.vm.setMode = () => {
            sent++;
            if (reason === "save") {
                h.vm.modeChangeTask = request.promise;
                saving.resolve();
                return true;
            }
            return request.promise;
        };
        if (reason === "flush") h.vm.flushSettings = () => request.promise;
        const response = h.vm.requestRoutingMode("global");
        if (reason === "revision") h.vm.profileApplyRevision++;
        if (reason === "core") h.vm.clashApi = {};
        if (reason === "directory" || reason === "flush") h.vm.profilesPath = "B";
        if (reason === "url") h.vm.profiles.files[0].url = "https://example.invalid/sub";
        if (reason === "save") {
            await saving.promise;
            await Vue.nextTick();
            h.vm.coreRunRevision++;
            request.reject(new Error("retired save"));
        } else request.resolve(false);
        assert.equal(await response, false, reason);
        assert.equal(sent, reason === "flush" ? 0 : 1, reason);
        assert.equal(h.notifications.length, reason === "current" ? 1 : 0, reason);
        assert.equal(h.vm.proxyBusy, false, reason);
    }
});

test("wake readiness cannot retire an explicit mode request during settings flush or PATCH", async () => {
    for (const stage of ["flush", "patch"]) {
        const status = deferred(),
            writing = deferred(),
            finished = deferred();
        const h = model({ sleep: async () => finished.promise });
        h.vm.profiles = { files: [], index: -1 };
        h.vm.createClashCoreRuntime = () => ({ getStatus: () => status.promise });
        let patches = 0;
        if (stage === "flush") h.vm.flushSettings = () => writing.promise;
        h.vm.setMode = async () => {
            patches++;
            if (stage === "patch") await writing.promise;
            return true;
        };
        const wake = h.page.watch.isAppSuspend.call(h.vm, false);
        assert.equal(h.vm.proxyBusy, false);
        const operation = h.vm.requestRoutingMode("global");
        status.resolve({ connected: true });
        await new Promise(setImmediate);
        assert.equal(h.calls.length, 0, stage);
        writing.resolve();
        assert.equal(await operation, true, stage);
        assert.equal(patches, 1);
        finished.resolve();
        h.gate.resolve({ success: true });
        await wake;
        assert.equal(h.calls.length, 1);
        assert.equal(h.vm.proxyBusy, false);
    }
});

test("routing mode remains busy until connection cleanup and saved mode effects finish", async () => {
    const h = model(),
        cleanup = deferred();
    h.vm.settings.connMode = true;
    h.vm.profiles = { files: [], index: -1 };
    h.vm.clashApi.closeConnections = () => cleanup.promise;
    h.vm.setMode = async () => {
        h.page.watch.mode.handler.call(h.vm, "global");
        return true;
    };
    const request = h.vm.requestRoutingMode("global");
    await Vue.nextTick();
    assert.equal(h.vm.proxyBusy, true);
    assert.equal(await h.vm.requestProfileToggle("tun", true), false);
    cleanup.resolve();
    assert.equal(await request, true);
    assert.equal(h.vm.proxyBusy, false);
});

test("service progress covers the window and makes settings and title controls inert until exit", () => {
    for (const serviceOperation of ["applying", "restarting"]) {
        const wrapper = mountView(
            {
                data: () => ({ serviceOperation, serviceOperationHint: "service in progress" }),
                components: {
                    StatusBar: { render: () => Vue.h("div", { class: "title" }) },
                    MainMenu: { render: () => null }
                },
                render: renderHomePage
            },
            { stubs: { RouterView: true } }
        );
        const overlay = wrapper.get("[role=status]");
        assert.equal(overlay.element.style.inset, "0");
        assert.equal(overlay.attributes("aria-busy"), "true");
        assert.ok(wrapper.get("main").element.hasAttribute("inert"));
        assert.ok(wrapper.get(".title").element.hasAttribute("inert"));
    }
});

test("directory recovery retains the input barrier and exposes a retryable Exit action without a busy spinner", async () => {
    let offers = 0;
    const wrapper = mountView(
        {
            data: () => ({
                theme: "light",
                serviceOperation: "recovery",
                serviceOperationHint: "Recovery failed",
                directoryRecoveryExitLabel: "Exit Application",
                profilesRecovery: null,
                startTime: 0,
                failedProfileTimes: [],
                menuKeyboardClickTimes: 0,
                statusIcon: "",
                statusHint: ""
            }),
            methods: {
                refreshProfile() {},
                showLogsFolder() {},
                offerDirectoryRecoveryExit() {
                    offers++;
                }
            },
            components: {
                StatusBar: { render: () => Vue.h("div", { class: "title" }) },
                MainMenu: { render: () => null }
            },
            render: renderHomePage
        },
        { stubs: { RouterView: true } }
    );
    const overlay = wrapper.get("[role=status]");
    assert.equal(overlay.attributes("aria-busy"), "false");
    assert.equal(wrapper.find(".cfw-operation-spinner").exists(), false);
    assert.ok(wrapper.get("main").element.hasAttribute("inert"));
    assert.ok(wrapper.get(".title").element.hasAttribute("inert"));
    assert.equal(overlay.get("button").text(), "Exit Application");
    await overlay.get("button").trigger("click");
    await overlay.get("button").trigger("click");
    assert.equal(offers, 2);
    assert.equal(wrapper.vm.serviceOperation, "recovery");
});
