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
        getPort: () => getPort({ host: "127.0.0.1" }),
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
    const manualPort = await getPort({ host: "127.0.0.1" });
    const writes = [],
        commits = [];
    let selectedPort = 0,
        prompts = 0;
    const page = homePage({
        net,
        readMixedPort: async () => 7890,
        showMessageBox: async () => ({ response: ++prompts === 1 ? 0 : 2 }),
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
    assert.equal(prompts, 1);
    assert.equal(model.settings.randomMixedPort, false);
    assert.deepEqual(writes, [[path.join("profile", "config.yaml"), "mixed-port", manualPort, 7890]]);
    assert.equal(commits[0].data["mixed-port"], manualPort);
});

test("manual and random recovery distinguish an inconclusive check from a confirmed collision", async () => {
    const { createTranslator } = require("../../main/src/shared/core/i18n/language");
    const { LoopbackPorts } = require("../../main/src/main/features/network/register-port-ipc");
    const { EventEmitter } = require("node:events");
    for (const choice of [0, 1])
        for (const locale of ["zh-CN", "en-US"])
            for (const fault of ["unknown", "scope", "status", "io"]) {
                const events = [],
                    labels = createTranslator(locale);
                const owner = { mainFrame: {} },
                    binds = [];
                const ports = new LoopbackPorts({
                    getMainWindow: () => ({ webContents: owner }),
                    clashApi: {
                        getConfig: async () => {
                            if (fault === "scope") throw Error("private scope failure");
                            return {
                                status: fault === "status" ? 500 : 200,
                                data: { "allow-lan": fault === "unknown", "bind-address": "fixture.invalid" }
                            };
                        }
                    },
                    net: {
                        isIP: require("node:net").isIP,
                        createServer: () =>
                            Object.assign(new EventEmitter(), {
                                listen(options) {
                                    binds.push([options.host, options.port]);
                                    this.emit("error", Object.assign(Error("private IO failure"), { code: "EIO" }));
                                },
                                close(done) {
                                    done();
                                }
                            })
                    },
                    dgram: { createSocket: () => assert.fail("no UDP probe after failed TCP") }
                });
                let choices = 0;
                const page = homePage({
                    getLanguage: () => labels,
                    getPort: async () => 24001,
                    checkMixedPort: async (port) => {
                        events.push("probe");
                        return ports.execute({ sender: owner, senderFrame: owner.mainFrame }, "mixed-available", port);
                    },
                    showMessageBox: async (options) => {
                        if (options.type === "error") {
                            events.push(options.message);
                            return { response: 0 };
                        }
                        return { response: choices++ === 0 ? choice : 2 };
                    },
                    updateYaml: async () => events.push("write"),
                    notify: () => events.push("notify")
                });
                const vm = {
                    ...page.methods,
                    clashMixedPort: 0,
                    mixedPort: 7890,
                    clashPath: "profile",
                    confData: {},
                    settings: { randomMixedPort: true },
                    $input: async () => ({ port: "24001" }),
                    clashApi: {
                        getConfig: async () => ({ status: 200, data: { "mixed-port": 0 } }),
                        patchConfig: async () => {
                            events.push("patch");
                            return { status: 400 };
                        }
                    },
                    setConfData() {
                        events.push("commit");
                    }
                };
                await vm.resolveMixedPortConflict();
                assert.equal(events.length, 2);
                assert.equal(events[0], "probe");
                assert.deepEqual(binds, fault === "io" ? [["127.0.0.1", 24001]] : []);
                if (fault !== "unknown") {
                    assert.match(events[1], locale === "zh-CN" ? /端口检测失败.*内核/ : /port check failed.*core/i);
                    assert.doesNotMatch(events[1], /private|EIO|24001/);
                } else
                    assert.match(
                        events[1],
                        locale === "zh-CN" ? /无法确认.*权限.*绑定地址/ : /cannot verify.*permissions.*bind address/i
                    );
                assert.equal(vm.settings.randomMixedPort, true);
                assert.equal(vm.clashMixedPort, 0);
            }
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
            readMixedPort: async () => 7890,
            checkMixedPort: async (port) => {
                checked.push(port);
                return port !== 24001;
            },
            showMessageBox: async (options) => {
                messages.push(options);
                if (messages.length > 3) return { response: 2 };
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

test("profile-driven modes still update the tray and close connections without writing back into the old card", async () => {
    const calls = [];
    const page = homePage({ electron: { ipcRenderer: { send: (...args) => calls.push(args) } } });
    const model = {
        ...page.data(),
        settings: { connMode: true },
        profilesPath: "fixture",
        profiles: {
            index: 0,
            files: [
                { time: "a.yml", mode: "rule" },
                { time: "b.yml", mode: "direct" }
            ]
        },
        updateTrayIcon: () => calls.push("icon"),
        clashApi: { closeConnections: async () => calls.push("close") },
        setMode: async ({ mode }) => {
            await page.watch.mode.handler.call(model, mode);
            return true;
        },
        changeProfile: async () => calls.push("old-write"),
        patchProfile: async ({ time, patch }) => calls.push([time, patch])
    };
    assert.equal(await page.methods.switchMode.call(model, "direct", false), true);
    assert.deepEqual(calls, ["icon", ["mode-changed", "direct"], "close"]);
    model.profiles.index = 1;
    model.profileActivation = {
        phase: "applied",
        directory: "fixture",
        runningTime: "b.yml",
        coreRevision: model.coreRunRevision
    };
    assert.equal(await page.methods.switchMode.call(model, "global"), true);
    assert.deepEqual(calls.slice(3), ["icon", ["mode-changed", "global"], "close", ["b.yml", { mode: "global" }]]);
});

test("a proxy snapshot cannot cross pending activation, directory change or A to B to A", async () => {
    const {
        saveProxyGroupSelection,
        pendingProxySelectionTime
    } = require("../../main/src/renderer/features/profiles/proxy-group-preferences");
    for (const changed of ["pending", "folder", "generation", "core", "replacement", "headers", "rename", "none"]) {
        const writes = [];
        const page = homePage({ saveProxyGroupSelection });
        const model = {
            ...page.data(),
            profilesPath: "original",
            profileActivation: { phase: "applied", directory: "original", runningTime: "a.yml", coreRevision: 0 },
            pfs: { index: 0, files: [{ time: "a.yml" }] },
            clashApi: {
                getProxies: async () => {
                    if (changed === "folder") model.profilesPath = "other";
                    if (changed === "replacement") model.pfs.files[0].url = "different";
                    if (changed === "headers") model.pfs.files[0].headers = "different";
                    if (changed === "rename") model.pfs.files[0] = { ...model.pfs.files[0], name: "new" };
                    if (changed === "generation") model.profileApplyRevision += 2;
                    if (changed === "core") model.coreRunRevision++;
                    return { data: { proxies: { group: { type: "Selector", name: "group", now: "DIRECT" } } } };
                }
            },
            changeProfile: async () => writes.push("old-write"),
            patchProfile: async ({ time, patch }) => writes.push([time, patch])
        };
        if (changed === "pending") model.profileApplyCount = 1;
        const running = page.methods.persistSelectedProxy.call(model);
        const same = changed === "none" || changed === "rename";
        assert.equal(pendingProxySelectionTime(model.clashApi), same ? "a.yml" : undefined);
        await running;
        assert.equal(pendingProxySelectionTime(model.clashApi), undefined);
        assert.deepEqual(writes, same ? [["a.yml", { selected: [{ name: "group", now: "DIRECT" }] }]] : []);
    }
});

test("manual mode cannot overtake an outstanding PATCH, write to a different card, or disappear during apply", async () => {
    const page = homePage();
    for (const scenario of ["pending", "different", "replaced", "reorder", "applying"]) {
        const calls = [];
        let reply;
        const model = {
            ...page.data(),
            profilesPath: "fixture",
            profiles: { index: 0, files: [{ time: "a.yml", url: "origin" }, { time: "b.yml" }] },
            async setMode({ mode, current }) {
                calls.push(mode);
                if (mode === "global")
                    await new Promise((resolve) => {
                        reply = resolve;
                    });
                if (!current()) return false;
                calls.push("commit");
                return true;
            }
        };
        if (scenario === "applying") {
            model.profileApplyCount = 1;
            assert.equal(await page.methods.switchMode.call(model, "direct"), false);
            assert.deepEqual(calls, []);
            continue;
        }
        const pending = page.methods.switchMode.call(model, "global");
        if (scenario === "pending") assert.equal(await page.methods.switchMode.call(model, "direct"), false);
        if (scenario === "different") model.profiles.index = 1;
        if (scenario === "replaced") model.profiles.files[0] = { time: "a.yml", url: "changed" };
        if (scenario === "reorder") {
            model.profiles.files.reverse();
            model.profiles.index = 1;
        }
        reply();
        const valid = scenario === "pending" || scenario === "reorder";
        assert.equal(await pending, valid);
        assert.deepEqual(calls, valid ? ["global", "commit"] : ["global"]);
        assert.equal(await page.methods.switchMode.call(model, "direct"), true);
    }
});

test("a current proxy preference save failure is visible and omits repository diagnostics", async () => {
    const { createTranslator } = require("../../main/src/shared/core/i18n/language");
    const { saveProxyGroupSelection } = require("../../main/src/renderer/features/profiles/proxy-group-preferences");
    for (const reason of ["refused", "threw", "retired", "saved"]) {
        const alerts = [];
        const labels = createTranslator(1);
        const page = homePage({
            saveProxyGroupSelection,
            getLanguage: () => labels,
            notify: (...args) => alerts.push(args)
        });
        const model = {
            ...page.data(),
            profilesPath: "fixture",
            pfs: { index: 0, files: [{ time: "one.yml" }] },
            profileActivation: { phase: "applied", directory: "fixture", runningTime: "one.yml", coreRevision: 0 },
            clashApi: {
                getProxies: async () => ({
                    data: { proxies: { group: { type: "Selector", name: "group", now: "DIRECT" } } }
                })
            },
            async patchProfile() {
                if (reason === "threw") throw Error("private path");
                if (reason === "retired") model.profileApplyRevision++;
                return reason === "saved";
            }
        };
        await page.methods.persistSelectedProxy.call(model);
        if (reason === "refused" || reason === "threw") {
            assert.equal(alerts.length, 1);
            assert.equal(alerts[0][1], labels.profileProxyUnsaved());
        } else assert.deepEqual(alerts, []);
    }
});

test("retrying a confirmed routing mode repeats only a failed preference write when Vue sees no mode transition", async () => {
    const { createTranslator } = require("../../main/src/shared/core/i18n/language");
    for (const outcome of ["rejected", "refused"]) {
        const page = homePage({ getLanguage: () => createTranslator(1), electron: { ipcRenderer: { send() {} } } });
        const writes = [];
        const requests = [];
        const model = {
            ...page.data(),
            profilesPath: "fixture",
            profileActivation: { phase: "applied", directory: "fixture", runningTime: "one.yaml", coreRevision: 0 },
            profiles: { index: 0, files: [{ time: "one.yaml", mode: "rule" }] },
            settings: {},
            mode: "rule",
            updateTrayIcon() {},
            setMode: async ({ mode }) => {
                requests.push(mode);
                if (mode !== model.mode) {
                    model.mode = mode;
                    page.watch.mode.handler.call(model, mode).catch(() => {});
                }
                return true;
            },
            async patchProfile({ time, patch, current }) {
                assert.ok(current());
                writes.push([time, patch.mode]);
                if (writes.length === 1) {
                    if (outcome === "refused") return false;
                    throw Error("private write failure");
                }
                model.profiles.files[0].mode = patch.mode;
                return true;
            }
        };
        await assert.rejects(page.methods.switchMode.call(model, "global"), /preference was not saved/);
        assert.equal(model.mode, "global");
        assert.equal(model.profiles.files[0].mode, "rule");
        assert.equal(await page.methods.switchMode.call(model, "global"), true);
        assert.equal(await page.methods.switchMode.call(model, "global"), true);
        assert.equal(model.profiles.files[0].mode, "global");
        assert.deepEqual(requests, ["global", "global", "global"]);
        assert.deepEqual(writes, [
            ["one.yaml", "global"],
            ["one.yaml", "global"]
        ]);
    }
});

test("an unsaved or unconfirmed runtime identity never writes routing or proxy preferences into the saved card", async () => {
    const { createTranslator } = require("../../main/src/shared/core/i18n/language");
    const { saveProxyGroupSelection } = require("../../main/src/renderer/features/profiles/proxy-group-preferences");
    for (const phase of ["partial", "unsaved", "unconfirmed", "unknown", "core", "directory"]) {
        const page = homePage({
            getLanguage: () => createTranslator(1),
            saveProxyGroupSelection,
            electron: { ipcRenderer: { send() {} } }
        });
        const writes = [],
            requests = [];
        const model = {
            ...page.data(),
            profilesPath: "fixture",
            profiles: { index: 0, files: [{ time: "a.yaml", mode: "rule" }, { time: "b.yaml" }] },
            get pfs() {
                return this.profiles;
            },
            profileActivation: {
                phase: ["core", "directory"].includes(phase) ? "applied" : phase,
                runningTime: ["core", "directory"].includes(phase) ? "a.yaml" : "b.yaml",
                directory: phase === "directory" ? "other" : "fixture",
                coreRevision: phase === "core" ? 2 : 0
            },
            mode: "global",
            settings: {},
            clashApi: { getProxies: async () => ({ data: { proxies: {} } }) },
            updateTrayIcon() {},
            setMode: async ({ mode }) => {
                requests.push(mode);
                return true;
            },
            patchProfile: async (value) => writes.push(value.time)
        };
        await page.watch.mode.handler.call(model, "global");
        await page.methods.persistSelectedProxy.call(model);
        await assert.rejects(page.methods.switchMode.call(model, "global"), /Confirm the running and startup profiles/);
        assert.deepEqual(requests, ["global"]);
        assert.deepEqual(writes, []);
    }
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
