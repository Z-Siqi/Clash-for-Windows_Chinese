"use strict";

const { mountView } = require("../fixtures/mount-view");
const { EventEmitter } = require("node:events");
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const net = require("node:net");
const path = require("node:path");
const getPort = require("../../main/node_modules/get-port");
const { homePage } = require("../fixtures/home-page");
const { assertRendererComposition } = require("../fixtures/assert-renderer-composition");

test("Home publishes all eight independent Windows tray combinations", () => {
    const { getRendererTrayIcon } = require("../../main/src/renderer/features/tray/renderer-tray-icon");
    const sent = [];
    const page = homePage({ electron: { ipcRenderer: { send: (_, icon) => sent.push(path.basename(icon)) } } });
    for (let mask = 0; mask < 8; mask++) {
        const isTun = !!(mask & 2),
            isMixin = !!(mask & 4);
        page.methods.updateTrayIcon.call({
            status: mask & 1 ? "proxy" : "default",
            isTunEnable: isTun,
            isMixinEnable: isMixin,
            $getTrayIcon: (enabled) => getRendererTrayIcon({ path, staticRoot: "static", enabled, isTun, isMixin })
        });
    }
    assert.deepEqual(
        sent,
        ["normal", "reverse", "pink", "green", "purple", "light_blue", "brown", "orange"].map(
            (color) => `tray_${color}.ico`
        )
    );
});

test("Home controller watches publish the native connection and retain profile observation", async () => {
    const sends = [],
        messages = [];
    const page = homePage({
        electron: { ipcRenderer: { send: (...args) => sends.push(args), invoke: async () => false, on() {} } },
        logger: { info: (message) => messages.push(message), warn() {}, error() {} }
    });
    const wrapper = mountView({
        render: () => null,
        data: () => ({ ...page.data(), controllerPort: 0, secret: "", settings: {}, menuItems: [], mode: "rule" }),
        watch: { controllerPort: page.watch.controllerPort, secret: page.watch.secret },
        beforeUnmount: page.beforeUnmount
    });
    assert.equal(sends.length, 0);
    wrapper.vm.controllerPort = 9090;
    await wrapper.vm.$nextTick();
    assert.deepEqual(sends, [["clash-core-info", { port: 9090, secret: "" }]]);
    assert.deepEqual(messages, ["controller changed"]);
    wrapper.vm.secret = "fixture-preference";
    await wrapper.vm.$nextTick();
    assert.deepEqual(sends.at(-1), ["clash-core-info", { port: 9090, secret: "fixture-preference" }]);
    wrapper.unmount();
});

test("Home traffic subscribes with injected paths and renders Enhanced Tray frames", () => {
    let messageHandler;
    let terminated = 0;
    const sends = [];
    const page = homePage({ electron: { ipcRenderer: { send: (...args) => sends.push(args) } } });
    const traffic = page.components.MainMenu.components.ClashTrafficView;
    const drawing = new Proxy(
        {},
        { get: (_target, key) => (key === "measureText" ? () => ({ width: 10 }) : () => {}) }
    );
    const model = {
        ...traffic.methods,
        ...traffic.data(),
        isWindowShow: true,
        trayDisabled: false,
        resourcesPath: "fixture",
        mode: "rule",
        colors: ["#000", "#fff"],
        settings: { trayOrders: [["traffic"], []] },
        canvas: {
            getContext: () => drawing,
            toDataURL: () => "data:image/png;base64,fixture",
            width: 10000,
            height: 69
        },
        iconImage: (source) => ({ source }),
        clashWSClient: () => ({
            on(_event, callback) {
                messageHandler = callback;
            },
            terminate() {
                terminated++;
            }
        })
    };
    model.setupRequest();
    assert.equal(model.trayIconImg.source, path.join("fixture", "static/imgs/logo_64_eyes.png"));
    messageHandler('{"up":1024,"down":2048}');
    assert.deepEqual(model.speed, { up: 1024, down: 2048 });
    assert.equal(sends.at(-1)[0], "speed-update");
    assert.equal(sends.at(-1)[2], 150);
    model.stopRequest();
    assert.equal(terminated, 1);
    assert.equal(model.client, null);
    assert.deepEqual(traffic.computed.colors.call({ theme: "mc" }), ["#2c2a38", "#ffffff"]);
});

test("traffic releases its retry and stream when the dashboard unmounts", () => {
    const traffic = homePage().components.MainMenu.components.ClashTrafficView;
    let terminated = 0,
        message;
    const stream = {
        on(_event, callback) {
            message = callback;
        },
        terminate() {
            terminated++;
        }
    };
    let connection = null;
    const wrapper = mountView({
        ...traffic,
        computed: {
            isWindowShow: () => true,
            trayDisabled: () => true,
            settings: () => ({}),
            resourcesPath: () => "fixture",
            clashWSClient: () => () => connection
        },
        methods: {
            ...traffic.methods,
            iconImage() {
                return {};
            },
            updateInterval() {}
        }
    });
    const vm = wrapper.vm;
    assert.equal(vm.canvas.tagName, "CANVAS");
    assert.equal(vm.canvas.width, 10000);
    assert.ok(vm.retryTimer);
    vm.canvas.getContext = () => ({});
    connection = stream;
    vm.setupRequest();
    assert.equal(vm.retryTimer, null);
    assert.equal(vm.client, stream);
    wrapper.unmount();
    message('{"up":1,"down":1}');
    assert.equal(terminated, 1);
    assert.deepEqual(vm.speed, { up: 0, down: 0 });
});

test("Home detaches its IPC and online listeners across an app remount", () => {
    const ipcRenderer = new EventEmitter();
    ipcRenderer.invoke = async () => false;
    let networks = 0,
        ssids = 0;
    const home = homePage({ electron: { ipcRenderer } });
    const component = {
        mounted: home.mounted,
        beforeUnmount: home.beforeUnmount,
        methods: {
            detectInterfaceName() {
                networks++;
            },
            refreshProfile() {},
            setSSIDOptions() {
                ssids++;
            }
        },
        render: () => null
    };
    for (let mount = 1; mount <= 2; mount++) {
        const view = mountView(component);
        assert.equal(ipcRenderer.listenerCount("wlan-status-changed"), 1);
        const lateError = ipcRenderer.listeners("wlan-status-listen-error")[0];
        ipcRenderer.emit("wlan-status-listen-error");
        ipcRenderer.emit("wlan-status-listen-error");
        window.dispatchEvent(new Event("online"));
        assert.equal(networks, mount);
        assert.equal(ssids, mount);
        view.unmount();
        assert.deepEqual(ipcRenderer.eventNames(), []);
        lateError();
        window.dispatchEvent(new Event("online"));
        assert.equal(networks, mount);
        assert.equal(ssids, mount);
    }
});

test("Home page: extracted owner includes dashboard shell and local child components", () => {
    const page = homePage();
    assert.equal(page.name, "landing-page");
    assert.equal(page.__scopeId, "data-v-68cbbc92");
    assert.equal(page.components.MainMenu.__scopeId, "data-v-149ea1bd");
    assert.equal(page.components.StatusBar.__scopeId, "data-v-65878d23");
    assert.equal(page.components.MainMenu.components.ClashTrafficView.__scopeId, "data-v-4f5120b9");
    assert.equal(page.components.MainMenu.components.RunTimeView.__scopeId, "data-v-05e7144a");
});

test("Home page: core lifecycle uses the injected client without constructing native capabilities", () => {
    const calls = [];
    const page = homePage({
        createClashCoreRuntime: (value) => {
            calls.push(value);
            return { marker: true };
        },
        createClashServiceApi: (value) => ({ serviceClient: value.client }),
        childProcess: { spawn() {} },
        fs: { marker: "fs" },
        path: { marker: "path" },
        httpClient: { marker: "axios" },
        logger: { transports: { console: {}, file: {} } }
    });
    const runtime = page.methods.createClashCoreRuntime();
    assert.equal(runtime.marker, true);
    assert.deepEqual(calls, [undefined]);
});

test("Home page: production entry delegates to the named factory", () => {
    assertRendererComposition("createHomePage", [
        "createHomePageComponents",
        "createHomePageOptions",
        "renderHomePage"
    ]);
});

test("Home page: occupied mixed port dialog can select, verify, and persist a random port", async () => {
    const writes = [],
        commits = [],
        patches = [];
    let selectedPort = 0;
    const page = homePage({
        net,
        getPort,
        showMessageBox: async (options) => {
            assert.equal(options.buttons.length, 3);
            return { response: 1 };
        },
        updateYaml: async (...args) => writes.push(args),
        sleep: async () => {},
        notify() {}
    });
    const model = {
        ...page.methods,
        isResolvingMixedPortConflict: false,
        clashMixedPort: 0,
        mixedPort: 7890,
        clashPath: "profile",
        confData: { mode: "rule", "mixed-port": 7890 },
        settings: { randomMixedPort: false },
        clashApi: {
            async patchConfig(value) {
                selectedPort = value["mixed-port"];
                patches.push(value);
                return { status: 204 };
            },
            async getConfig() {
                return { status: 200, data: { "mixed-port": selectedPort } };
            }
        },
        setConfData: (payload) => commits.push(payload)
    };

    await model.resolveMixedPortConflict();

    assert.ok(selectedPort > 0);
    assert.equal(model.clashMixedPort, selectedPort);
    assert.deepEqual(patches, [{ "mixed-port": selectedPort }]);
    assert.deepEqual(writes, [[path.join("profile", "config.yaml"), "mixed-port", selectedPort]]);
    assert.equal(commits[0].data["mixed-port"], selectedPort);
});

test("Home page: occupied mixed port dialog accepts a checked manual port", async () => {
    const manualPort = await getPort();
    const writes = [],
        commits = [];
    let selectedPort = 0;
    const page = homePage({
        net,
        showMessageBox: async () => ({ response: 0 }),
        updateYaml: async (...args) => writes.push(args),
        sleep: async () => {},
        notify() {}
    });
    const model = {
        ...page.methods,
        isResolvingMixedPortConflict: false,
        clashMixedPort: 0,
        mixedPort: 7890,
        clashPath: "profile",
        confData: { "mixed-port": 7890 },
        settings: { randomMixedPort: true },
        async patchSettings({ obj }) {
            Object.assign(this.settings, obj);
        },
        $input: async () => ({ port: String(manualPort) }),
        clashApi: {
            async patchConfig(value) {
                selectedPort = value["mixed-port"];
                return { status: 204 };
            },
            async getConfig() {
                return { status: 200, data: { "mixed-port": selectedPort } };
            }
        },
        setConfData: (payload) => commits.push(payload)
    };

    await model.resolveMixedPortConflict();

    assert.equal(selectedPort, manualPort);
    assert.equal(model.settings.randomMixedPort, false);
    assert.deepEqual(writes, [[path.join("profile", "config.yaml"), "mixed-port", manualPort]]);
    assert.equal(commits[0].data["mixed-port"], manualPort);
});

test("Home recovery checks mixed protocol scope for manual and random choices without committing rejected candidates", async () => {
    for (const manual of [true, false]) {
        const checked = [],
            patches = [],
            writes = [],
            messages = [],
            candidates = [24001, 24002];
        let actual = 0;
        const page = homePage({
            getPort: async () => candidates.shift(),
            checkMixedPort: async (port) => {
                checked.push(port);
                return port !== 24001;
            },
            showMessageBox: async (options) => {
                messages.push(options);
                return { response: manual ? 0 : 1 };
            },
            updateYaml: async (...args) => writes.push(args)
        });
        const vm = {
            ...page.methods,
            clashMixedPort: 0,
            mixedPort: 7890,
            clashPath: "profile",
            confData: {},
            settings: { randomMixedPort: true },
            $input: async () => ({ port: String(candidates.shift()) }),
            clashApi: {
                getConfig: async () => ({ status: 200, data: { "mixed-port": actual } }),
                patchConfig: async (value) => {
                    actual = value["mixed-port"];
                    patches.push(actual);
                    return { status: 204 };
                }
            },
            setConfData({ data }) {
                this.confData = data;
            }
        };
        await vm.resolveMixedPortConflict();
        assert.deepEqual(checked, [24001, 24002]);
        assert.deepEqual(patches, [24002]);
        assert.equal(writes.length, 1);
        assert.equal(vm.settings.randomMixedPort, !manual);
        assert.equal(vm.confData["mixed-port"], 24002);
        assert.equal(vm.isResolvingMixedPortConflict, false);
        assert.equal(messages.filter((message) => message.type === "error").length, manual ? 1 : 0);
    }
});

test("Home recovery holds the proxy operation guard until its port dialog is dismissed", async () => {
    const page = homePage({ showMessageBox: async () => ({ response: 2 }) });
    const vm = { ...page.methods, clashMixedPort: 0, isResolvingMixedPortConflict: false };
    const recovering = vm.resolveMixedPortConflict();
    assert.equal(page.computed.proxyBusy.call(vm), true);
    await recovering;
    assert.equal(page.computed.proxyBusy.call(vm), false);
});

test("Home page: restart transients cannot open the mixed-port recovery dialog", async () => {
    let probes = 0;
    let dialogs = 0;
    const page = homePage({
        sleep: async () => {},
        showMessageBox: async () => {
            dialogs += 1;
            return { response: 2 };
        }
    });
    const model = {
        ...page.methods,
        isCoreRestarting: true,
        isResolvingMixedPortConflict: false,
        get proxyBusy() {
            return page.computed.proxyBusy.call(this);
        },
        clashStatus: "connected",
        clashMixedPort: 0,
        clashApi: {
            getConfig: async () => {
                probes += 1;
                return { status: 200, data: { "mixed-port": 0 } };
            }
        }
    };

    assert.equal(await model.checkMixedPortConflict(), false);
    model.isCoreRestarting = false;
    model.clashStatus = "disconnected";
    assert.equal(await model.checkMixedPortConflict(), false);
    assert.equal(probes, 0);
    assert.equal(dialogs, 0);

    model.clashStatus = "connected";
    assert.equal(await model.checkMixedPortConflict(), true);
    assert.equal(probes, 3);
    assert.equal(dialogs, 1);
});

test("Home recovery rechecks every shared busy state after asynchronous conflict confirmation", async () => {
    for (const busy of [
        "proxyOperation",
        "profileApplyCount",
        "serviceOperation",
        "isResolvingMixedPortConflict",
        "isCoreRestarting"
    ]) {
        const page = homePage({ sleep: async () => {} });
        let confirm,
            dialogs = 0;
        const vm = {
            ...page.methods,
            clashMixedPort: 0,
            clashStatus: "connected",
            get proxyBusy() {
                return page.computed.proxyBusy.call(this);
            },
            clashApi: {
                getConfig: () =>
                    new Promise((resolve) => {
                        confirm = resolve;
                    })
            },
            resolveMixedPortConflict: async () => {
                dialogs++;
            }
        };
        const checking = vm.checkMixedPortConflict();
        vm[busy] = busy === "proxyOperation" ? "port" : true;
        vm.clashApi.getConfig = async () => ({ status: 200, data: { "mixed-port": 0 } });
        confirm({ status: 200, data: { "mixed-port": 0 } });
        assert.equal(await checking, false, busy);
        assert.equal(dialogs, 0, busy);
    }
});

test("Home page: routing mode changes publish both the tray image and menu mode", async () => {
    const page = homePage();
    const calls = [];
    const model = {
        updateTrayIcon: () => calls.push("icon"),
        settings: { connMode: false },
        profiles: { files: [], index: -1 },
        changeProfile() {},
        clashApi: { closeConnections: async () => {} }
    };
    const modePage = homePage({
        electron: {
            ipcRenderer: { send: (...args) => calls.push(args), invoke: async () => false, on() {} },
            shell: {}
        }
    });
    await modePage.watch.mode.handler.call(model, "global");
    assert.deepEqual(calls, ["icon", ["mode-changed", "global"]]);
});

test("directory recovery Exit remains retryable after cancellation and retires with its Home", async () => {
    const page = homePage();
    const home = { ...page.data(), ...page.methods, settings: {} };
    let offers = 0;
    home.setDirectoryRecoveryExit(async () => {
        offers++;
        return false;
    });
    assert.equal(await home.offerDirectoryRecoveryExit(), false);
    assert.equal(await home.offerDirectoryRecoveryExit(), false);
    assert.equal(offers, 2);
    page.beforeUnmount.call(home);
    assert.equal(await home.offerDirectoryRecoveryExit(), false);
    assert.equal(offers, 2);
});
