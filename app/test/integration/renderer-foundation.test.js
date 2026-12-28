"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { Vue, mountComponent } = require("../fixtures/vue-dom");
const Vuex = require("vuex");
const Router = require("vue-router");
const { createRendererRouter } = require("../../main/src/renderer/features/renderer-ui/router");
const { mountRendererApplication } = require("../../main/src/renderer/entry/mount-application");
const { createGlobalMixin } = require("../../main/src/renderer/entry/global-mixin");
const { useRouteScroll } = require("../../main/src/renderer/core/ui/use-route-scroll");
const { render: renderHomePage } = require("../../main/src/renderer/features/home/page.template.html");
const { createIpcTransport } = require("../../main/src/renderer/core/native/ipc-transport");
const { rendererPath } = require("../fixtures/renderer-harness");
const { h, nextTick } = Vue;

test("every renderer route and fallback resolves using the production keep-alive policy", async () => {
    const pages = Object.fromEntries(
        ["home", "general", "proxy", "provider", "log", "server", "connection", "router", "setting", "about"].map(
            (name) => [name, { name, render: () => h("div") }]
        )
    );
    const router = createRendererRouter({ Router, pages, history: Router.createMemoryHistory() });
    for (const name of Object.keys(pages).filter((name) => name !== "home")) {
        await router.push("/home/" + name);
        const route = router.currentRoute.value;
        assert.equal(route.matched[0].components.default, pages.home);
        assert.equal(route.matched[1].components.default, pages[name]);
        assert.equal(!!route.meta.keepAlive, name !== "log");
    }
    await router.push("/unknown");
    assert.equal(router.currentRoute.value.path, "/home/general");
});

test("cached routes restore both DOM and component scroll panes while Logs remounts", async (t) => {
    const pane = { render: () => h("div", { class: "pane" }) };
    const pages = {
        home: {
            components: { StatusBar: pane, MainMenu: pane },
            setup: () => ({
                theme: "light",
                serviceOperation: false,
                startTime: 0,
                failedProfileTimes: [],
                menuKeyboardClickTimes: 0,
                refreshProfile() {},
                statusIcon: "",
                statusHint: "",
                showLogsFolder() {}
            }),
            render: renderHomePage
        }
    };
    let logMounts = 0;
    pages.log = {
        mounted() {
            logMounts++;
        },
        render: () => h("div", "logs")
    };
    const scrolls = new WeakMap();
    const scrollTo = HTMLElement.prototype.scrollTo;
    HTMLElement.prototype.scrollTo = function (options) {
        this.scrollTop = options.top;
        scrolls.set(this, options.behavior);
    };
    t.after(() => {
        if (scrollTo) HTMLElement.prototype.scrollTo = scrollTo;
        else delete HTMLElement.prototype.scrollTo;
    });
    for (const [name, type] of [
        ["general", "div"],
        ["proxy", pane],
        ["server", pane]
    ]) {
        pages[name] = {
            setup: useRouteScroll,
            render: () => h(type, { class: "scroll-pane", ref: "mixin-scroll-content" })
        };
    }
    const router = createRendererRouter({ Router, pages, history: Router.createMemoryHistory() });
    await router.push("/home/general");
    const root = mountComponent({ render: () => h(Router.RouterView) }, { plugins: [router] });
    t.after(root.unmount);
    for (const name of ["general", "proxy", "server"]) {
        await router.push("/home/" + name);
        await nextTick();
        const element = root.element.querySelector(".scroll-pane");
        element.scrollTop = 43;
        await router.push("/home/log");
        element.scrollTop = 0;
        await router.push("/home/" + name);
        await nextTick();
        assert.equal(root.element.querySelector(".scroll-pane"), element);
        assert.equal(element.scrollTop, 43);
        assert.equal(scrolls.get(element), "instant");
    }
    assert.equal(logMounts, 3);
});

test("mounted applications isolate dialogs, inherit the app store and update their theme", async (t) => {
    async function create(marker) {
        const store = Vuex.createStore({
            state: { app: { settings: {}, clashPath: "", theme: "light" } },
            getters: { theme: (state) => state.app.theme, clashApi: () => null },
            mutations: {
                changeTheme(state, theme) {
                    state.app.theme = theme;
                }
            }
        });
        const router = Router.createRouter({
            history: Router.createMemoryHistory(),
            routes: [
                {
                    path: "/",
                    component: {
                        data: () => ({ startup: "" }),
                        created() {
                            this.startup = this.$toast("dashboard " + marker);
                        },
                        render() {
                            return h("p", this.startup);
                        }
                    }
                }
            ]
        });
        await router.push("/");
        const element = document.body.appendChild(document.createElement("div"));
        const app = mountRendererApplication({
            router,
            store,
            Vuex,
            platform: "linux",
            document: { body: document.body, getElementById: () => element },
            plugins: [],
            dialogs: {
                alert: {
                    data: () => ({ count: 0 }),
                    methods: {
                        show() {
                            return [++this.count, this.theme, this.$store];
                        }
                    },
                    render: () => h("div", { class: "dialog-" + marker })
                },
                toast: {
                    methods: {
                        show(value) {
                            return value;
                        }
                    },
                    render: () => null
                }
            }
        });
        t.after(() => {
            app.unmount();
            element.remove();
        });
        return { app, store, element, actions: app.config.globalProperties };
    }
    const first = await create("first"),
        second = await create("second");
    assert.equal(first.element.textContent, "dashboard first");
    assert.ok(document.body.querySelector(":scope > .dialog-first"));
    assert.equal(document.body.className, "theme-light");
    first.store.commit("changeTheme", "dark");
    await nextTick();
    assert.equal(document.body.className, "theme-dark");
    assert.deepEqual(first.actions.$alert(), [1, "dark", first.store]);
    assert.deepEqual(first.actions.$alert(), [2, "dark", first.store]);
    assert.deepEqual(second.actions.$alert(), [1, "light", second.store]);
    assert.equal(second.actions.$toast("saved"), "saved");
});

test("the renderer preserves a host's inconclusive mixed-port probe and rejects malformed replies", async (t) => {
    const { EventEmitter } = require("node:events");
    const { createRendererRuntime } = require("../../main/src/renderer/entry/create-renderer-runtime");
    const { LoopbackPorts } = require("../../main/src/main/features/network/register-port-ipc");
    const owner = { mainFrame: {} },
        event = { sender: owner, senderFrame: owner.mainFrame };
    const host = new EventEmitter();
    const ports = new LoopbackPorts({
        getMainWindow: () => ({ webContents: owner }),
        net: { isIP: require("node:net").isIP, createServer: () => assert.fail("unexpected TCP bind") },
        dgram: { createSocket: () => assert.fail("unexpected UDP bind") },
        clashApi: {
            getConfig: async () => ({ status: 200, data: { "allow-lan": true, "bind-address": "fixture.invalid" } })
        }
    });
    let reply = "host";
    host.send = () => {};
    host.invoke = async (channel, operation, port) => {
        if (channel !== "loopback-port") return;
        assert.equal(operation, "mixed-available");
        assert.equal(port, 24001);
        return reply === "host" ? ports.execute(event, operation, port) : reply;
    };
    const runtime = createRendererRuntime({
        Vuex,
        modifyState: Vue.reactive({ language: 1 }),
        staticRoot: "fixture",
        windowObject: window,
        processObject: { platform: "linux", arch: "x64" },
        electronHost: { ipcRenderer: host }
    });
    t.after(() => runtime.dispose());
    assert.equal(await runtime.checkMixedPort(24001), null);
    for (reply of [true, false]) assert.equal(await runtime.checkMixedPort(24001), reply);
    for (reply of [1, 0, "true", {}, undefined]) await assert.rejects(runtime.checkMixedPort(24001));
});

test("unmount retires runtime listeners, streams and pending host callbacks before a dashboard remount", async () => {
    const { EventEmitter } = require("node:events");
    const { createRendererRuntime } = require("../../main/src/renderer/entry/create-renderer-runtime");
    const host = new EventEmitter();
    const calls = [],
        replies = [],
        apiReplies = [];
    host.send = (...args) => calls.push(args);
    host.invoke = async (...args) => {
        calls.push(args);
        if (args[0] === "clash-api") return new Promise((resolve) => apiReplies.push(resolve));
        if (args[0] === "core-lifecycle" && args[1] === "start") return new Promise((resolve) => replies.push(resolve));
    };
    const channels = ["clash-stream-event", "core-lifecycle-event", "dhcp-event", "native-theme-updated"];
    async function mount() {
        const runtime = createRendererRuntime({
            Vuex,
            modifyState: Vue.reactive({ language: 1 }),
            staticRoot: "fixture",
            windowObject: window,
            processObject: { platform: "linux", arch: "x64" },
            electronHost: { ipcRenderer: host }
        });
        const events = [];
        const route = {
            created() {
                runtime.electron.ipcRenderer.on("native-theme-updated", (_event, dark) => {
                    runtime.store.commit("SET_SHOULD_USE_DARK_THEME", { shouldUseDarkTheme: dark });
                });
            },
            render: () => h("p", "route")
        };
        const router = Router.createRouter({
            history: Router.createMemoryHistory(),
            routes: [{ path: "/", component: route }]
        });
        await router.push("/");
        const element = document.body.appendChild(document.createElement("div"));
        const app = mountRendererApplication({
            router,
            store: runtime.store,
            Vuex,
            platform: "linux",
            document: { body: document.body, getElementById: () => element },
            plugins: [],
            dialogs: {},
            dispose: runtime.dispose
        });
        const pending = runtime.coreLifecycle.start({
            clashPath: "/temporary",
            logLevel: "silent",
            isLocalMode: true,
            onCoreReady() {
                events.push("ready");
            },
            onServiceFallback() {
                events.push("fallback");
            }
        });
        const requestId = calls.findLast((args) => args[0] === "core-lifecycle" && args[1] === "start")[2].requestId;
        await runtime.dhcpService.start({ config: {} }, (type) => events.push(type));
        runtime.store.state.app.confData = { "external-controller": "127.0.0.1:9090" };
        const read = runtime.store.getters.clashApi.getConnections();
        runtime.store.getters.clashWSClient("logs").on("message", (value) => events.push(value));
        const streamId = calls.findLast((args) => args[0] === "clash-stream" && args[1] === "start")[2].id;
        // This stream is still waiting for its first controller port when the app closes.
        runtime.store.state.app.confData = {};
        const waiting = runtime.store.getters.clashWSClient("traffic");
        runtime.scheduler.add(() => events.push("tick"), 100000);
        return {
            runtime,
            events,
            pending,
            read,
            requestId,
            streamId,
            waiting,
            close() {
                app.unmount();
                element.remove();
            }
        };
    }
    const first = await mount();
    for (const channel of channels) assert.equal(host.listenerCount(channel), 1, channel);
    const late = Object.fromEntries(channels.map((channel) => [channel, host.listeners(channel)[0]]));
    first.runtime.store.commit("SET_IS_SUB_VIEW_SHOW", { isShow: true });
    first.runtime.store.commit("SET_IS_SUB_VIEW_SHOW", { isShow: false });
    first.close();
    await new Promise((resolve) => setTimeout(resolve, 80));
    assert.equal(first.runtime.store.state.app.isSubViewShow, true, "unmount retires the pending subview close");
    for (const channel of channels) assert.equal(host.listenerCount(channel), 0, channel);
    assert.equal(first.waiting.readyState, 3);
    assert.deepEqual(first.runtime.scheduler.getAll(), []);
    assert.ok(calls.some((args) => args[0] === "clash-stream" && args[1] === "stop" && args[2].id === first.streamId));
    assert.ok(calls.some((args) => args[0] === "dhcp" && args[1] === "stop"));
    assert.equal(
        calls.some((args) => args[0] === "core-lifecycle" && args[1] === "stop"),
        false
    );
    const readId = calls.find((args) => args[0] === "clash-api")[2].id;
    assert.ok(calls.some((args) => args[0] === "clash-api-cancel" && args[1] === readId));
    apiReplies[0]({ ok: true, value: "retired" });
    await assert.rejects(first.read, { code: "ERR_CANCELED" });
    const current = await mount();
    apiReplies[1]({ ok: true, value: "active" });
    assert.equal(await current.read, "active");
    for (const channel of channels) assert.equal(host.listenerCount(channel), 1, channel);
    late["native-theme-updated"]({}, true);
    late["clash-stream-event"]({}, { id: first.streamId, type: "message", value: "obsolete" });
    late["core-lifecycle-event"]({}, { requestId: first.requestId, type: "ready" });
    late["dhcp-event"]({}, { type: "obsolete" });
    replies[0]({ fallback: true });
    await first.pending;
    assert.deepEqual(first.events, []);
    assert.notEqual(first.runtime.store.state.app.shouldUseDarkTheme, true);
    host.emit("core-lifecycle-event", {}, { requestId: first.requestId, type: "ready" });
    host.emit("clash-stream-event", {}, { id: first.streamId, type: "message", value: "obsolete" });
    host.emit("core-lifecycle-event", {}, { requestId: current.requestId, type: "ready" });
    host.emit("clash-stream-event", {}, { id: current.streamId, type: "message", value: "live" });
    host.emit("dhcp-event", {}, { type: "bound" });
    host.emit("native-theme-updated", {}, true);
    replies[1]({ fallback: true });
    await current.pending;
    assert.deepEqual(current.events, ["ready", "live", "bound", "fallback"]);
    assert.equal(current.runtime.store.state.app.shouldUseDarkTheme, true);
    await assert.rejects(first.runtime.coreLifecycle.start({}), /disposed/);
    await assert.rejects(first.runtime.dhcpService.updatePolicy({}), /unmounted/);
    current.close();
    for (const channel of channels) assert.equal(host.listenerCount(channel), 0, channel);
});

test("failed renderer composition releases its native listeners", () => {
    const { EventEmitter } = require("node:events");
    const { startRenderer } = require("../../main/src/renderer/entry/start-renderer");
    const ipcRenderer = new EventEmitter();
    ipcRenderer.invoke = async () => {};
    assert.throws(
        () =>
            startRenderer({
                electronHost: { ipcRenderer },
                windowObject: window,
                documentObject: document,
                staticRoot: "fixture",
                processObject: { platform: "linux", arch: "x64" }
            }),
        /Monaco/
    );
    assert.deepEqual(ipcRenderer.eventNames(), []);
});

test("reactive renderer state crosses IPC as plain structured-cloneable data", async () => {
    const state = Vue.reactive({ profiles: [{ name: "example" }] });
    const calls = [];
    const receive = (channel, ...args) => {
        calls.push(structuredClone(channel === "cfw-repository" ? args[1].settings : args.at(-1)));
    };
    const transport = createIpcTransport({ send: receive, invoke: receive });
    const payload = { selected: state.profiles[0], profiles: state.profiles, binary: new Uint8Array([1, 2]) };
    transport.send("show-notification", payload);
    await transport.invoke("cfw-repository", "settings-save", { home: "/temporary", settings: payload });
    await transport.invoke("dialog", "showMessageBox", payload);
    for (const result of calls) {
        assert.equal(result.selected, result.profiles[0]);
        assert.deepEqual(result.profiles, [{ name: "example" }]);
        assert.deepEqual(result.binary, new Uint8Array([1, 2]));
    }
});

test("the shared mixin waits for durable settings before relaunch and exit", async () => {
    const calls = [];
    let release;
    const pending = new Promise((resolve) => {
        release = resolve;
    });
    const mixin = createGlobalMixin({
        Vuex,
        platform: "win32",
        ipcRenderer: { invoke: async (...args) => calls.push(args) }
    });
    const context = {
        ...mixin.methods,
        $store: {
            async dispatch(action) {
                assert.equal(action, "FLUSH_SETTINGS");
                calls.push(["settings-pending"]);
                await pending;
                calls.push(["settings-saved"]);
            }
        }
    };
    const restarting = context.reloadElectron();
    await Promise.resolve();
    assert.deepEqual(calls, [["settings-pending"]]);
    release();
    await restarting;
    assert.deepEqual(calls, [["settings-pending"], ["settings-saved"], ["app", "relaunch"], ["app", "exit", 0]]);
    assert.equal(mixin.computed.isWindows(), true);
});

test("a rejected settings flush prevents relaunch and exit", async () => {
    const calls = [];
    const mixin = createGlobalMixin({ Vuex, ipcRenderer: { invoke: async (...args) => calls.push(args) } });
    const context = {
        ...mixin.methods,
        $store: {
            async dispatch(action) {
                assert.equal(action, "FLUSH_SETTINGS");
                throw Object.assign(Error("synthetic pending write failed"), { code: "CFW_SETTINGS_PERSIST_FAILED" });
            }
        }
    };
    await assert.rejects(context.reloadElectron(), { code: "CFW_SETTINGS_PERSIST_FAILED" });
    assert.deepEqual(calls, []);
});

test("the renderer entry composes pages, capabilities and singleton dialogs once", () => {
    const source = fs.readFileSync(path.join(path.dirname(rendererPath), "entry/start-renderer.js"), "utf8");
    for (const call of [
        "createRendererRuntime({",
        "createSharedComponents({",
        "createRendererPages({",
        "createRendererRouter({",
        "createRendererCapabilities({",
        "mountRendererApplication({"
    ]) {
        assert.equal(source.split(call).length, 2, call);
    }
    assert.match(source, /dialogs: components\.dialogs/);
    assert.match(source, /plugins: \[capabilities\]/);
});
