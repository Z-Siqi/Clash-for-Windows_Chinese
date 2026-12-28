"use strict";

const { homeWorkflow } = require("../fixtures/home-workflow");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createGeneralPageOptions } = require("../../main/src/renderer/features/clash-core/general-page-options");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");

function createWorkflow(overrides = {}) {
    const labels = new Proxy(
        {},
        {
            get(_target, key) {
                return () => String(key);
            }
        }
    );
    const cacheValues = new Map();
    const calls = [];
    const dependencies = {
        getLanguage: () => labels,
        path: { join: (...parts) => parts.join("/"), resolve: (value) => value },
        fs: {},
        moment: () => ({ format: () => "2026-09-23 10:00" }),
        yaml: { parse: () => ({}), stringify: String },
        httpClient: {},
        zlib: {},
        tarStream: {},
        childProcess: {},
        sudoExec() {},
        electron: { ipcRenderer: { invoke: async () => "0.20.39" }, shell: {}, clipboard: {} },
        cache: { get: (key) => cacheValues.get(key), put: (key, value) => cacheValues.set(key, value) },
        keys: {
            AUTO_LAUNCH: "auto",
            TAP_INFO: "tap",
            SYSTEM_PROXY_COMMAND: "command",
            GEOIP_TOKEN: "token",
            GEOIP_URL: "url"
        },
        getNetworkInterfaces: () => [],
        coreConfigRepository: { load: async () => ({ "mixed-port": 7890 }) },
        checkMixedPort: async () => true,
        platform: { isMacOS: () => false, isWindows: () => false, isLinux: () => true },
        updateApplication: async () => "update.exe",
        logger: { info: (value) => calls.push(["log", value]) },
        connectedStatus: "connected",
        service: {
            needUpdate: () => false,
            install: async () => {},
            uninstall: async () => {},
            update: async () => {}
        },
        firewall: { add: async () => {}, remove: async () => {}, status: async () => false },
        utilities: {
            updateYaml: async (...args) => calls.push(["yaml", ...args]),
            showMessageBox: async () => ({ response: 0 }),
            notify() {}
        },
        ensureMixinDefaults() {},
        validateMixinSettings() {},
        schedule: (callback) => callback(),
        repeat() {},
        ...overrides
    };
    return { workflow: createGeneralPageOptions(dependencies), calls, cacheValues };
}

test("General hides old diagnostics while the current profile is unconfirmed, applying or partially applied", () => {
    const { workflow } = createWorkflow();
    for (const phase of ["unknown", "applying", "partial", "failed", "applied", "unsaved", "unconfirmed"]) {
        const vm = {
            clashStatus: "connected",
            currentProfilePayload: { tun: { enable: true } },
            homeState: { profileActivation: { phase, runningTime: phase === "failed" ? undefined : "a.yml" } }
        };
        assert.equal(
            workflow.computed.networkStateKnown.call(vm),
            ["applied", "unsaved", "unconfirmed"].includes(phase)
        );
    }
});

test("Home Directory reports a nonempty native error or rejection once and ignores stale results", async () => {
    require("../fixtures/compiled-templates");
    const { pageOptions } = require("../fixtures/renderer-pages");
    for (const language of [0, 1]) {
        const labels = createTranslator(language),
            alerts = [],
            requests = [];
        let resolve, reject;
        const { general } = pageOptions(labels, {
            electron: {
                ipcRenderer: {
                    invoke: (...args) => {
                        requests.push(args);
                        return new Promise((done, fail) => {
                            resolve = done;
                            reject = fail;
                        });
                    }
                }
            }
        });
        const view = {
            settings: { proxyCore: "mihomo" },
            clashPath: "home",
            $alert: async (value) => alerts.push(value)
        };
        for (const outcome of ["success", "error", "rejection", "path", "core"]) {
            const path = view.clashPath;
            const action = general.methods.handleHomeDirectoryOpen.call(view);
            assert.deepEqual(alerts, []);
            if (outcome === "path") view.clashPath = "portable";
            if (outcome === "core") view.settings.proxyCore = "clash";
            if (outcome === "rejection") reject(Error("private path"));
            else resolve(outcome === "success" ? "" : "private path");
            await action;
            assert.deepEqual(requests.at(-1), ["application-folder", "home", path]);
            const expected =
                outcome === "error" || outcome === "rejection"
                    ? [{ title: labels.homeDirectory(), content: labels.homeDirectoryOpenFailed() }]
                    : [];
            assert.deepEqual(alerts.splice(0), expected);
        }
    }
});

test("the legacy Script tester is available only for Clash, including direct action calls", async () => {
    const { workflow } = createWorkflow();
    let opened = 0;
    const page = {
        settings: { proxyCore: "mihomo" },
        $script: async () => {
            opened++;
        }
    };
    assert.equal(workflow.computed.scriptModeVisible.call(page), false);
    assert.equal(await workflow.methods.handleShowScriptTestDialog.call(page), false);
    assert.equal(opened, 0);
    page.settings.proxyCore = "clash";
    assert.equal(workflow.computed.scriptModeVisible.call(page), true);
    await workflow.methods.handleShowScriptTestDialog.call(page);
    assert.equal(opened, 1);
});

test("TAP status keeps its last confirmed value on transient failures and accepts confirmed removal", async () => {
    let state = true;
    const { workflow } = createWorkflow({
        platform: { isWindows: () => true },
        getTapInstalled: async () => {
            if (state instanceof Error) throw state;
            return state;
        }
    });
    const page = { ...workflow.data(), ...workflow.methods, clashPath: "temporary-profile" };
    state = null;
    await page.refreshTapStatus();
    assert.equal(page.tapInstalled, null);
    state = true;
    await page.refreshTapStatus();
    assert.equal(page.tapInstalled, true);
    for (state of [null, undefined, Error("temporary native failure")]) {
        await page.refreshTapStatus();
        assert.equal(page.tapInstalled, true);
    }
    state = false;
    await page.refreshTapStatus();
    assert.equal(page.tapInstalled, false);
});

test("late TAP observations cannot overwrite a newer confirmed result", async () => {
    const answers = [];
    const { workflow } = createWorkflow({
        platform: { isWindows: () => true },
        getTapInstalled: () => new Promise((resolve) => answers.push(resolve))
    });
    const page = { ...workflow.data(), ...workflow.methods, tapInstalled: true, clashPath: "temporary-profile" };
    const old = page.refreshTapStatus(),
        current = page.refreshTapStatus();
    answers[1](false);
    await current;
    answers[0](true);
    await old;
    assert.equal(page.tapInstalled, false);
});

test("General dialogs localize service status, later/copy buttons, port validation and GeoIP fields", async () => {
    for (const language of [0, 1]) {
        const labels = createTranslator(language),
            dialogs = [],
            inputs = [],
            alerts = [],
            serviceDialogs = [];
        const { workflow } = createWorkflow({
            getLanguage: () => labels,
            platform: { isMacOS: () => true, isWindows: () => false, isLinux: () => false },
            utilities: {
                showMessageBox: async (options) => {
                    dialogs.push(options);
                    return { response: 1 };
                }
            },
            service: {
                needUpdate: async () => false,
                inspect: async () => ({ installed: true, reachable: true, managed: true })
            }
        });
        const page = {
            ...workflow.data(),
            ...workflow.methods,
            isLocalMode: false,
            proxyBusy: false,
            ...homeWorkflow({ requestSystemProxy: async () => false, retryServiceManagement: async () => true }),
            clashPath: "temporary-profile",
            $select: async (options) => {
                serviceDialogs.push(options);
                return [0];
            },
            $input: async (options) => {
                inputs.push(options);
                throw Error("cancel");
            },
            setupComponent() {},
            $alert: (options) => alerts.push(options)
        };
        await page.installService();
        assert.equal(serviceDialogs.at(-1).items[0], labels.serviceRetryManagement());
        assert.match(serviceDialogs.at(-1).message, new RegExp(labels.serviceInstalled()));
        page.isLocalMode = true;
        await page.handleSystemProxySwitchClick();
        assert.equal(dialogs.at(-1).buttons[1], labels.later());
        await page.handleEditMixedPort();
        assert.equal(inputs.at(-1).data[0].validate("0"), labels.invalidPort());
        assert.equal(inputs.at(-1).data[0].validate("7890"), "");
        await page.copyProxyCommands();
        assert.equal(inputs.at(-1).confirmText, labels.copy());
        await page.updateGeoipDB();
        assert.equal(inputs.at(-1).data[0].name, labels.maxMindLicenseKey());
        const windows = createWorkflow({ getLanguage: () => labels, platform: { isWindows: () => true } }).workflow;
        await windows.methods.updateGeoipDB.call({ $alert: (options) => alerts.push(options) });
        assert.equal(alerts.at(-1).title, labels.note());
    }
});

test("core switching clears the old version and discards an in-flight response", async () => {
    const { workflow } = createWorkflow();
    let finishOld;
    const page = {
        ...workflow.data(),
        ...workflow.methods,
        clashStatus: "connected",
        settings: { proxyCore: "clash" },
        clashApi: {
            isReady: () => true,
            getVersion: () =>
                new Promise((resolve) => {
                    finishOld = resolve;
                })
        }
    };
    page.clashCoreVersion = "old";
    const oldRequest = page.fetchCoreVersion();
    page.settings.proxyCore = "mihomo";
    workflow.watch["settings.proxyCore"].call(page);
    assert.equal(page.clashCoreVersion, "");
    page.clashApi.getVersion = async () => ({ status: 200, data: { version: "v1.19.0", meta: true } });
    await page.fetchCoreVersion();
    finishOld({ status: 200, data: { version: "2023.08.17", premium: true } });
    await oldRequest;
    assert.equal(page.clashCoreVersion, "Mihomo v1.19.0");
});

test("disconnect invalidates pending core versions and reconnect refreshes the page", async () => {
    const { workflow } = createWorkflow();
    let finish;
    let refreshes = 0;
    const page = {
        ...workflow.data(),
        ...workflow.methods,
        clashStatus: "connected",
        settings: { proxyCore: "clash" },
        setupComponent() {
            refreshes++;
        },
        clashApi: {
            isReady: () => true,
            getVersion: () =>
                new Promise((resolve) => {
                    finish = resolve;
                })
        }
    };
    const pending = page.fetchCoreVersion();
    page.clashStatus = "disconnected";
    workflow.watch.clashStatus.call(page, "disconnected");
    finish({ status: 200, data: { version: "old" } });
    await pending;
    assert.equal(page.clashCoreVersion, "");
    await page.fetchCoreVersion();
    page.clashStatus = "connected";
    workflow.watch.clashStatus.call(page, "connected");
    assert.equal(refreshes, 1);
});

test("the version action explains manual connection and opens only the fixed HTTPS root after approval", async () => {
    const { normalizeExternalUrl } = require("../../main/src/shared/core/network/external-url-policy");
    for (const [proxyCore, language] of [
        ["mihomo", 0],
        ["clash", 1]
    ]) {
        const opened = [],
            prompts = [];
        let response = 0,
            reads = 0,
            copies = 0;
        const { workflow } = createWorkflow({
            getLanguage: () => createTranslator(language),
            utilities: {
                showMessageBox: async (options) => {
                    prompts.push(options);
                    return { response };
                }
            },
            electron: {
                shell: { openExternal: async (url) => opened.push(url) },
                clipboard: { writeText: () => copies++ }
            }
        });
        const view = {
            controllerPort: 9090,
            settings: { proxyCore },
            get secret() {
                reads++;
                return "";
            }
        };
        for (response of [0, -1, undefined, 2]) {
            await workflow.methods.openExternalDashboard.call(view);
            assert.equal(opened.length, 0);
        }
        response = 1;
        await workflow.methods.openExternalDashboard.call(view);
        assert.equal(prompts.length, 5);
        const { message, detail, buttons, defaultId, cancelId } = prompts.at(-1);
        assert.equal(buttons[0], createTranslator(language).cancel());
        assert.equal(defaultId, 0);
        assert.equal(cancelId, 0);
        assert.ok(message.includes("yacd.haishan.me"));
        assert.ok(detail.includes("127.0.0.1:9090") && detail.includes("config.yaml"));
        assert.ok(detail.includes("http://127.0.0.1:9090") && detail.includes("API Base URL"));
        assert.ok(
            detail.includes(
                language === 0 ? "添加后，在列表中选中该条连接" : "After adding the connection, select it in the list"
            )
        );
        assert.ok(message === createTranslator(language).confirmDashboard({ url: "https://yacd.haishan.me/" }));
        assert.ok(detail === createTranslator(language).dashboardPrivacy({ address: "http://127.0.0.1:9090" }));
        assert.ok(!detail.includes("https://127.0.0.1") && !detail.includes("?") && !detail.includes("#"));
        assert.ok(/第三方|third.party/i.test(detail));
        assert.equal(reads, 0);
        assert.equal(copies, 0);
        assert.equal(opened.length, 1);
        assert.ok(opened[0] === "https://yacd.haishan.me/");
        assert.ok(normalizeExternalUrl(opened[0], { allowLoopbackHttp: true }));
    }
});

test("dashboard launch errors and invalid controller ports are reported without native details", async () => {
    let prompts = 0,
        opens = 0;
    const alerts = [],
        labels = createTranslator(1);
    const { workflow } = createWorkflow({
        getLanguage: () => labels,
        utilities: { showMessageBox: async () => ({ response: ++prompts }) },
        electron: {
            shell: {
                openExternal: async () => {
                    opens++;
                    throw Error("private native detail");
                }
            }
        }
    });
    const view = { settings: {}, controllerPort: 0, $alert: async ({ content }) => alerts.push(content) };
    await workflow.methods.openExternalDashboard.call(view);
    assert.equal(prompts, 0);
    assert.equal(opens, 0);
    view.controllerPort = 9090;
    await workflow.methods.openExternalDashboard.call(view);
    assert.equal(opens, 1);
    assert.deepEqual(alerts, [labels.dashboardPortUnavailable(), labels.dashboardLaunchFailed()]);
});

test("general page mixed-port edit validates, patches and persists one integer value", async () => {
    const patches = [],
        commits = [];
    const { workflow, calls } = createWorkflow();
    let actualPort = 7890;
    const page = {
        ...workflow.methods,
        port: 7890,
        settings: { randomMixedPort: true },
        async patchSettings({ obj }) {
            Object.assign(this.settings, obj);
        },
        clashPath: "profile",
        confData: { mode: "rule" },
        $input: async () => ({ port: "65535" }),
        ...homeWorkflow({
            runProxyOperation: async (name, action) => {
                assert.equal(name, "port");
                return action();
            }
        }),
        clashApi: {
            getConfig: async () => ({ status: 200, data: { "mixed-port": actualPort } }),
            patchConfig: async (value) => {
                patches.push(value);
                actualPort = value["mixed-port"];
                return { status: 204 };
            }
        },
        setConfData: (value) => commits.push(value),
        setupComponent() {
            calls.push(["setup"]);
        }
    };

    await page.handleEditMixedPort();

    assert.equal(page.port, 65535);
    assert.equal(page.settings.randomMixedPort, false);
    assert.deepEqual(patches, [{ "mixed-port": 65535 }]);
    assert.deepEqual(commits, [{ data: { mode: "rule", "mixed-port": 65535 } }]);
    assert.deepEqual(calls, [["yaml", "profile/config.yaml", "mixed-port", 65535, 7890], ["setup"]]);
});

test("general page system proxy switch delegates to the shared operation owner", async () => {
    const requests = [];
    const { workflow } = createWorkflow();
    const page = {
        ...workflow.methods,
        systemProxyLoading: false,
        isSystemProxyOn: false,
        confData: { "mixed-port": 7890 },
        ...homeWorkflow({
            requestSystemProxy: async (enabled) => {
                requests.push(enabled);
                return true;
            }
        })
    };

    await page.handleSystemProxySwitchClick();

    assert.equal(page.systemProxyLoading, false);
    assert.deepEqual(requests, [true]);
});

test("general page firewall toggle rechecks canonical state before choosing add or remove", async () => {
    const calls = [],
        commits = [];
    const { workflow } = createWorkflow({
        firewall: {
            add: async () => calls.push("add"),
            remove: async () => calls.push("remove"),
            status: async () => {
                calls.push("status");
                return true;
            }
        }
    });
    const page = {
        ...workflow.methods,
        isFetchingFirewallRule: false,
        isFirewallRuleExist: false,
        setIsFirewallRuleExist: (payload) => commits.push(payload)
    };

    await page.handleAddFirewallRules();

    assert.deepEqual(calls, ["status", "remove", "status"]);
    assert.deepEqual(commits, [{ isExist: true }]);
    assert.equal(page.isFetchingFirewallRule, false);
});

test("general page opens the trusted release page without downloading or executing an installer", async () => {
    const opened = [],
        copied = [];
    const { workflow } = createWorkflow({
        electron: {
            ipcRenderer: { invoke: async () => "unused" },
            shell: { openExternal: async (value) => opened.push(value) },
            clipboard: { writeText: (value) => copied.push(value) }
        },
        updateApplication: async () => {
            throw new Error("must not download executable updates");
        },
        childProcess: {
            spawnSync: () => {
                throw new Error("must not execute installers");
            }
        }
    });
    const releasePage = "https://github.com/Z-Siqi/Clash-for-Windows_Chinese/releases/tag/1.2.3";
    const page = {
        ...workflow.methods,
        ...homeWorkflow({
            newVersionInfo: { url: "https://objects.example/app.exe", version: "1.2.3", log: "notes", releasePage },
            checkForUpdate: async () => {}
        }),
        $select: async (options) => {
            assert.equal(options.message, "notes");
            assert.equal(options.html, undefined);
            return [0];
        },
        $alert() {}
    };

    await page.openGithubRelease();
    assert.deepEqual(opened, [releasePage]);
    assert.deepEqual(copied, []);
});

test("core and service-mode changes refresh firewall state and ignore superseded responses", async () => {
    const pending = [],
        committed = [];
    const { workflow } = createWorkflow({
        platform: { isWindows: () => true },
        firewall: { status: () => new Promise((resolve) => pending.push(resolve)) }
    });
    const page = {
        clashPath: "temporary-profile",
        filesPath: "temporary-files",
        ...workflow.methods,
        settings: { proxyCore: "clash" },
        setIsFirewallRuleExist: (value) => committed.push(value),
        invalidateCoreVersion() {}
    };
    workflow.watch["settings.proxyCore"].call(page);
    page.settings.proxyCore = "mihomo";
    workflow.watch["settings.proxyCore"].call(page);
    workflow.watch.isLocalMode.call(page);
    pending[2](true);
    pending[1](false);
    pending[0](false);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(committed, [{ isExist: true }]);
});

test("general page route entry loads version, service status and initializes the page", async () => {
    const calls = [];
    const { workflow } = createWorkflow({
        electron: {
            ipcRenderer: {
                invoke: async (...args) => {
                    calls.push(["invoke", ...args]);
                    return "1.2.3";
                }
            },
            shell: {},
            clipboard: {}
        },
        service: {
            needUpdate: () => {
                calls.push(["service"]);
                return true;
            }
        },
        schedule: (callback, delay) => {
            calls.push(["schedule", delay]);
            callback();
        }
    });
    const page = {
        ...workflow.data(),
        ...workflow.methods,
        clashPath: "temporary-profile",
        setupComponent() {
            calls.push(["setup"]);
        },
        setupSwitches() {
            calls.push(["switches"]);
        }
    };

    workflow.beforeRouteEnter(null, null, (callback) => callback(page));
    await new Promise((resolve) => setImmediate(resolve));

    assert.equal(page.version, "v1.2.3");
    assert.equal(page.serviceNeedUpdate, true);
    assert.deepEqual(calls, [["invoke", "app", "getVersion"], ["service"], ["setup"], ["schedule", 1], ["switches"]]);
});

test("General route setup retires pending version, service and scheduled switch work per view", async () => {
    for (const pause of ["version", "service", "switches"]) {
        const calls = [];
        let release, scheduled, entered;
        const wait = new Promise((resolve) => {
            release = resolve;
        });
        const { workflow } = createWorkflow({
            electron: {
                ipcRenderer: {
                    invoke: async (...args) => {
                        assert.deepEqual(args, ["app", "getVersion"]);
                        calls.push("version");
                        if (pause === "version") await wait;
                        return "1";
                    }
                }
            },
            schedule(callback, delay) {
                assert.equal(delay, 1);
                scheduled = callback;
            }
        });
        const view = {
            ...workflow.data(),
            settings: { proxyCore: "mihomo" },
            clashPath: "sample",
            refreshFirewallStatus() {
                calls.push("firewall");
            },
            async refreshServiceStatus() {
                calls.push("service");
                if (pause === "service") await wait;
            },
            setupComponent() {
                calls.push("setup");
            },
            setupSwitches() {
                calls.push("switches");
            }
        };
        workflow.beforeRouteEnter({}, {}, (callback) => {
            entered = callback(view);
        });
        await new Promise(setImmediate);
        let left = 0;
        workflow.beforeRouteLeave.call(view, {}, {}, () => left++);
        assert.equal(left, 1);
        release();
        await entered;
        if (pause === "switches") scheduled();
        else assert.equal(scheduled, undefined);
        assert.deepEqual(
            calls,
            pause === "version"
                ? ["version"]
                : pause === "service"
                  ? ["version", "firewall", "service"]
                  : ["version", "firewall", "service", "setup"]
        );
        calls.length = 0;
        workflow.beforeRouteEnter({}, {}, (callback) => {
            entered = callback(view);
        });
        await entered;
        scheduled();
        assert.deepEqual(calls, ["version", "firewall", "service", "setup", "switches"]);
        workflow.beforeUnmount.call(view);
        scheduled();
        assert.equal(calls.filter((x) => x === "switches").length, 1);
    }
});

test("service install, update and uninstall keep the blocker through relaunch", async () => {
    for (const action of ["install", "update", "uninstall"]) {
        let finishService, finishReload;
        let operations = 0;
        const { workflow } = createWorkflow({
            service: {
                [action]: () => {
                    operations++;
                    return new Promise((resolve) => {
                        finishService = resolve;
                    });
                }
            }
        });
        const home = { serviceOperation: "" };
        Object.defineProperty(home, "proxyBusy", { get: () => !!home.serviceOperation });
        const page = {
            ...workflow.data(),
            ...workflow.methods,
            ...homeWorkflow(home),
            devMode: false,
            $nextTick: async () => {},
            reloadElectron: () =>
                new Promise((resolve) => {
                    finishReload = resolve;
                })
        };
        const request = page.applyServiceChange(action);
        assert.equal(home.serviceOperation, "applying");
        await Promise.resolve();
        assert.equal(await page.applyServiceChange(action), false);
        assert.equal(operations, 1);
        finishService();
        await new Promise((resolve) => setImmediate(resolve));
        assert.equal(home.serviceOperation, "restarting");
        finishReload();
        assert.equal(await request, true);
        assert.equal(home.serviceOperation, "restarting");
    }
});

test("service failures and development mode release the blocker; cancelled dialogs do not start work", async () => {
    for (const failure of ["service", "reload", null]) {
        const { workflow } = createWorkflow({
            service: {
                install: async () => {
                    if (failure === "service") throw Error("service failed");
                }
            }
        });
        const home = { proxyBusy: false, serviceOperation: "" };
        const page = {
            ...workflow.data(),
            ...workflow.methods,
            ...homeWorkflow(home),
            devMode: !failure,
            $nextTick: async () => {},
            reloadElectron: async () => {
                if (failure === "reload") throw Error("reload failed");
            },
            $select: async () => {
                throw Error("cancelled");
            }
        };
        if (failure) await assert.rejects(page.applyServiceChange("install"), /failed/);
        else assert.equal(await page.applyServiceChange("install"), true);
        assert.equal(home.serviceOperation, "");
        await page.installService();
        assert.equal(page.serviceDialogOpen, false);
        assert.equal(home.serviceOperation, "");
    }
});

test("General status refresh cannot reset an in-flight shared system proxy lock", () => {
    const { workflow } = createWorkflow();
    const page = { ...workflow.data(), ...homeWorkflow({ proxyOperation: "system", proxyBusy: true }) };
    workflow.methods.setupSwitches.call(page);
    assert.equal(workflow.computed.systemProxyBusy.call(page), true);
    assert.equal(workflow.computed.proxyBusy.call(page), true);
});

test("shared profile reloads disable both switches but only the initiating switch shows progress", () => {
    const { workflow } = createWorkflow();
    for (const operation of ["tun", "mixin", ""]) {
        const page = { ...homeWorkflow({ proxyOperation: operation, profileApplyCount: 1, proxyBusy: true }) };
        assert.equal(workflow.computed.tunLoading.call(page), operation === "tun");
        assert.equal(workflow.computed.mixinLoading.call(page), operation === "mixin");
        assert.equal(workflow.computed.proxyBusy.call(page), true);
    }
});

test("final configuration action opens an in-app status dialog before the optional read-only preview", async () => {
    const { workflow } = createWorkflow({ yaml: { stringify: () => "tun:\n  enable: false" } });
    const calls = [];
    const page = {
        networkStateKnown: true,
        currentProfilePayload: { tun: { enable: false } },
        networkWarnings: ["networkTunOverridden"],
        proxyBusy: true,
        ...homeWorkflow({ tun2socks: null }),
        $select: async (options) => {
            calls.push(options);
            return [0];
        },
        $code: async (options) => {
            calls.push(options);
        }
    };
    await workflow.methods.handlePreviewCurrentPayload.call(page);
    assert.equal(calls[0].title, "networkConfiguration");
    assert.match(calls[0].message, /networkTunOverridden/);
    assert.match(calls[0].message, /networkApplying/);
    assert.deepEqual(calls[0].items, ["previewSubmittedConfiguration", "cancel"]);
    assert.equal(calls[1].readOnly, true);
    calls.length = 0;
    page.$select = async (options) => {
        calls.push(options);
        return [1];
    };
    await workflow.methods.handlePreviewCurrentPayload.call(page);
    assert.equal(calls.length, 1);
});

test("startup native read probes wait for a data root and retry on readiness with confirmed negative results", async () => {
    const calls = [];
    const { workflow } = createWorkflow({
        platform: { isWindows: () => true },
        service: {
            needUpdate: async () => {
                calls.push("service");
                return false;
            }
        },
        getTapInstalled: async () => {
            calls.push("tap");
            return false;
        }
    });
    const page = {
        ...workflow.data(),
        ...workflow.methods,
        clashPath: "",
        serviceNeedUpdate: true,
        tapInstalled: true,
        setupComponent() {
            return this.refreshTapStatus();
        },
        setupSwitches() {}
    };
    await workflow.beforeRouteEnter({}, {}, (callback) => callback(page));
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(calls, []);
    assert.equal(page.serviceNeedUpdate, true);
    assert.equal(page.tapInstalled, true);
    page.clashPath = "temporary-profile";
    await workflow.watch.clashPath.call(page);
    assert.deepEqual(calls, ["service", "tap"]);
    assert.equal(page.serviceNeedUpdate, false);
    assert.equal(page.tapInstalled, false);
});

test("late native startup probes cannot overwrite a newer data directory and keeps confirmed state on transient refusal", async () => {
    const serviceAnswers = [],
        tapAnswers = [];
    const { workflow } = createWorkflow({
        platform: { isWindows: () => true },
        service: { needUpdate: () => new Promise((resolve) => serviceAnswers.push(resolve)) },
        getTapInstalled: () => new Promise((resolve) => tapAnswers.push(resolve))
    });
    const page = { ...workflow.data(), ...workflow.methods, clashPath: "old-profile" };
    const old = workflow.watch.clashPath.call(page);
    page.clashPath = "new-profile";
    const current = workflow.watch.clashPath.call(page);
    serviceAnswers[1](true);
    tapAnswers[1](true);
    await current;
    serviceAnswers[0](false);
    tapAnswers[0](false);
    await old;
    assert.equal(page.serviceNeedUpdate, true);
    assert.equal(page.tapInstalled, true);
    page.clashPath = "";
    await workflow.watch.clashPath.call(page);
    assert.equal(serviceAnswers.length, 2);
    assert.equal(tapAnswers.length, 2);
});

test("service readiness probe retains its confirmed state on a transient native failure", async () => {
    const { workflow } = createWorkflow({
        service: {
            needUpdate: async () => {
                throw Error("temporary native failure");
            }
        }
    });
    const page = { ...workflow.data(), ...workflow.methods, clashPath: "temporary-profile", serviceNeedUpdate: true };
    await page.refreshServiceStatus();
    assert.equal(page.serviceNeedUpdate, true);
});

test("service dialog distinguishes installation, helper reachability, local fallback and safe reason in both locales", async () => {
    for (const language of [0, 1]) {
        const labels = createTranslator(language),
            actions = [],
            dialogs = [];
        let managed = false;
        const { workflow } = createWorkflow({
            getLanguage: () => labels,
            service: {
                needUpdate: async () => false,
                inspect: async () => ({ installed: true, reachable: true, managed }),
                coreState: async () => ({
                    managed,
                    local: !managed,
                    reason: managed ? "" : "CFW_SERVICE_START_TIMEOUT"
                }),
                install: async () => {
                    actions.push("install");
                },
                uninstall: async () => {
                    actions.push("uninstall");
                },
                update: async () => {
                    actions.push("update");
                }
            }
        });
        const page = {
            ...workflow.data(),
            ...workflow.methods,
            ...homeWorkflow({
                proxyBusy: false,
                retryServiceManagement: async () => {
                    actions.push("retry");
                    managed = true;
                    return true;
                }
            }),
            clashPath: "temporary-home",
            isLocalMode: true,
            proxyBusy: false,
            $select: async (options) => {
                dialogs.push(options);
                return [0];
            },
            $alert: async () => {
                throw Error("successful retry should not show failure");
            }
        };
        await page.installService();
        assert.deepEqual(actions, ["retry"]);
        assert.equal(dialogs[0].items[0], labels.serviceRetryManagement());
        for (const text of [
            labels.serviceInstalled(),
            labels.serviceHelperReachable(),
            labels.serviceCoreLocal(),
            "CFW_SERVICE_START_TIMEOUT"
        ]) {
            assert.ok(dialogs[0].message.includes(text));
        }
        assert.equal(page.serviceDetails.managed, true);
        assert.equal(page.serviceDetails.local, false);
    }
});

test("failed management retry retains diagnostics and offers no implicit install, uninstall or update", async () => {
    const alerts = [],
        mutations = [];
    const { workflow } = createWorkflow({
        service: {
            needUpdate: async () => false,
            inspect: async () => ({ installed: true, reachable: true, managed: false }),
            coreState: async () => ({ managed: false, local: false, reason: "CFW_SERVICE_STOP_UNCONFIRMED" }),
            install: async () => mutations.push("install"),
            update: async () => mutations.push("update"),
            uninstall: async () => mutations.push("uninstall")
        }
    });
    const page = {
        ...workflow.data(),
        ...workflow.methods,
        ...homeWorkflow({ proxyBusy: false, retryServiceManagement: async () => false }),
        clashPath: "temporary-home",
        proxyBusy: false,
        isLocalMode: false,
        $select: async () => [0],
        $alert: async (options) => alerts.push(options)
    };
    await page.installService();
    assert.deepEqual(mutations, []);
    assert.equal(alerts.length, 1);
    assert.match(alerts[0].content, /CFW_SERVICE_STOP_UNCONFIRMED/);
    assert.equal(page.serviceDetails.managed, false);
    assert.equal(page.serviceDetails.local, false);
});

test("an uninstalled helper offers installation independently of the current core mode", async () => {
    for (const [language, unavailable] of [
        [0, "助手不可达"],
        [1, "Helper unavailable"]
    ]) {
        const labels = createTranslator(language);
        let dialog;
        const { workflow } = createWorkflow({
            getLanguage: () => labels,
            service: {
                needUpdate: async () => false,
                inspect: async () => ({
                    installed: false,
                    reachable: false,
                    managed: false,
                    reason: "CFW_SERVICE_NOT_INSTALLED"
                })
            }
        });
        const page = {
            ...workflow.data(),
            ...workflow.methods,
            clashPath: "temporary-home",
            proxyBusy: false,
            isLocalMode: false,
            $select: async (options) => {
                dialog = options;
                return [1];
            }
        };
        await page.installService();
        assert.deepEqual(dialog.items, [labels.install(), labels.cancel()]);
        assert.ok(dialog.message.split("\n").includes(labels.serviceNotInstalled()));
        assert.ok(dialog.message.split("\n").includes(unavailable));
        assert.equal(labels.serviceHelperUnavailable(), unavailable);
    }
});

test("firewall observation waits for both exact roots and retries after startup publishes them", async () => {
    let probes = 0;
    const { workflow } = createWorkflow({
        platform: { isWindows: () => true },
        firewall: {
            status: async () => {
                probes++;
                return false;
            }
        }
    });
    const page = {
        ...workflow.data(),
        ...workflow.methods,
        settings: { proxyCore: "mihomo" },
        setIsFirewallRuleExist() {},
        refreshServiceStatus: async () => {},
        refreshTapStatus: async () => {},
        clashPath: "",
        filesPath: ""
    };
    await page.refreshFirewallStatus();
    page.clashPath = "temporary-home";
    await workflow.watch.clashPath.call(page);
    assert.equal(probes, 0);
    page.filesPath = "temporary-files";
    await workflow.watch.clashPath.call(page);
    assert.equal(probes, 1);
});

test("unreachable helper status appears once in each locale and keeps its diagnostic code", () => {
    for (const language of [0, 1]) {
        const labels = createTranslator(language);
        const { workflow } = createWorkflow({ getLanguage: () => labels });
        const page = {
            serviceDetails: {
                installed: true,
                reachable: false,
                managed: false,
                local: true,
                reason: "CFW_SERVICE_UNAVAILABLE"
            }
        };
        const message = workflow.methods.serviceStatusMessage.call(page);
        assert.equal(message.split(labels.serviceHelperUnavailable()).length - 1, 1);
        assert.match(message, /CFW_SERVICE_UNAVAILABLE/);
        assert.ok(message.includes(labels.serviceInstalled()));
        assert.ok(message.includes(labels.serviceCoreLocal()));
        assert.doesNotMatch(message, /[;；]/);
        if (language === 1) assert.equal(labels.serviceRetryManagement(), "Retry");
    }
});

test("General validates port text before taking the lock and accepts both TCP boundaries", async () => {
    for (const input of ["", " ", "0", "-1", "65536", "1.5", "2e2", "7890x", "1", "65535"]) {
        const valid = input === "1" || input === "65535";
        const trace = [];
        let actual = 7890;
        const { workflow } = createWorkflow({
            checkMixedPort: async (port) => {
                trace.push(["probe", port]);
                return true;
            },
            utilities: { updateYaml: async (_file, _key, value) => trace.push(["save", value]) }
        });
        const page = {
            settings: { randomMixedPort: true },
            port: actual,
            clashPath: "isolated",
            confData: { "mixed-port": actual },
            ...homeWorkflow({
                async runProxyOperation(name, action) {
                    trace.push(["lock", name]);
                    return action();
                }
            }),
            clashApi: {
                async getConfig() {
                    trace.push(["read", actual]);
                    return { status: 200, data: { "mixed-port": actual } };
                },
                async patchConfig(value) {
                    actual = value["mixed-port"];
                    trace.push(["patch", actual]);
                    return { status: 204 };
                }
            },
            async $input({ data }) {
                trace.push(["validate", data[0].validate(input)]);
                return { port: input };
            },
            patchSettings: async ({ obj }) => trace.push(["random", obj.randomMixedPort]),
            setConfData: ({ data }) => trace.push(["publish", data["mixed-port"]]),
            setupComponent: () => trace.push(["refresh"])
        };
        assert.equal(await workflow.methods.handleEditMixedPort.call(page), valid);
        const port = Number(input);
        assert.deepEqual(
            trace,
            valid
                ? [
                      ["validate", ""],
                      ["lock", "port"],
                      ["read", 7890],
                      ["probe", port],
                      ["patch", port],
                      ["read", port],
                      ["save", port],
                      ["random", false],
                      ["read", port],
                      ["publish", port],
                      ["refresh"]
                  ]
                : [["validate", "invalidPort"]]
        );
        assert.equal(page.port, valid ? port : 7890);
    }
});
test("manual edits cannot publish a stale listener when the core changes during a save", async (t) => {
    for (const fault of ["changed", "zero", "own", "observed", "offline", "invalid", "status"])
        await t.test(fault, async () => {
            const initial = fault === "own" ? 24001 : 7890;
            const writes = [],
                patches = [],
                alerts = [],
                commits = [];
            let actual = initial,
                readsAfterSave = 0;
            const { workflow } = createWorkflow({
                utilities: {
                    async updateYaml(_file, _key, value) {
                        writes.push(value);
                        if (["changed", "own"].includes(fault)) actual = 31002;
                        if (fault === "zero") actual = 0;
                    }
                }
            });
            const page = {
                settings: { randomMixedPort: true },
                port: initial,
                clashPath: "isolated",
                confData: { "mixed-port": 7890 },
                ...homeWorkflow({ runProxyOperation: async (_name, action) => action() }),
                clashApi: {
                    async getConfig(options) {
                        if (writes.length) {
                            readsAfterSave++;
                            assert.equal(options.timeout, 1000);
                            if (fault === "offline") throw Error("private core failure");
                            if (fault === "invalid") return { status: 200, data: { "mixed-port": 65536 } };
                            if (fault === "status") return { status: 500, data: { "mixed-port": actual } };
                            if (fault === "observed") page.port = 31002;
                        }
                        return { status: 200, data: { "mixed-port": actual } };
                    },
                    async patchConfig(value) {
                        actual = value["mixed-port"];
                        patches.push(actual);
                        return { status: 204 };
                    }
                },
                $input: async () => ({ port: "24001" }),
                patchSettings: async ({ obj }) => Object.assign(page.settings, obj),
                setConfData: (value) => commits.push(value),
                $alert: async ({ content }) => alerts.push(content),
                setupComponent() {}
            };
            assert.equal(await workflow.methods.handleEditMixedPort.call(page), false);
            assert.deepEqual(commits, []);
            assert.deepEqual(patches, fault === "own" ? [] : [24001]);
            assert.deepEqual(writes, [24001]);
            assert.equal(readsAfterSave, 1);
            assert.deepEqual(alerts, ["mixedPortVerifyFailed"]);
            assert.equal(page.settings.randomMixedPort, false);
            assert.equal(
                page.port,
                ["offline", "invalid", "status"].includes(fault) ? -1 : fault === "zero" ? 0 : 31002
            );
        });
});
test("General leaves an inconclusive port untouched and reports why in each language", async () => {
    for (const locale of ["zh-CN", "en-US"])
        for (const failure of [false, true]) {
            const events = [];
            const { workflow } = createWorkflow({
                getLanguage: () => createTranslator(locale),
                checkMixedPort: async () => {
                    events.push("probe");
                    if (failure) throw Error("private probe failure");
                    return null;
                },
                utilities: { updateYaml: async () => events.push("write") }
            });
            const page = {
                port: 7890,
                clashPath: "fixture",
                confData: { "mixed-port": 7890 },
                settings: { randomMixedPort: true },
                ...homeWorkflow({ runProxyOperation: async (_name, action) => action() }),
                clashApi: {
                    getConfig: async () => ({ status: 200, data: { "mixed-port": 7890 } }),
                    patchConfig: async () => {
                        events.push("patch");
                        return { status: 400 };
                    }
                },
                $input: async () => ({ port: "24001" }),
                patchSettings: async () => events.push("persist"),
                setConfData: () => events.push("publish"),
                $alert: async ({ content }) => events.push(content),
                setupComponent() {}
            };
            assert.equal(await workflow.methods.handleEditMixedPort.call(page), false);
            assert.equal(events.length, 2);
            assert.equal(events[0], "probe");
            if (failure) {
                assert.match(events[1], locale === "zh-CN" ? /端口检测失败.*内核/ : /port check failed.*core/i);
                assert.doesNotMatch(events[1], /private|24001/);
            } else
                assert.match(
                    events[1],
                    locale === "zh-CN" ? /无法确认.*权限.*绑定地址/ : /cannot verify.*permissions.*bind address/i
                );
            assert.equal(page.port, 7890);
            assert.equal(page.settings.randomMixedPort, true);
        }
});
test("manual port restores config and core if persisting fixed-port intent fails", async () => {
    let actual = 7890;
    const writes = [],
        alerts = [],
        commits = [];
    const { workflow } = createWorkflow({
        coreConfigRepository: { load: async () => ({ "mixed-port": writes.at(-1) ?? 7890 }) },
        utilities: { updateYaml: async (_file, _key, value) => writes.push(value) }
    });
    const page = {
        settings: { randomMixedPort: true },
        port: 7890,
        clashPath: "isolated",
        confData: { "mixed-port": 7890 },
        ...homeWorkflow({ runProxyOperation: async (_name, action) => action() }),
        clashApi: {
            getConfig: async () => ({ status: 200, data: { "mixed-port": actual } }),
            patchConfig: async (value) => {
                actual = value["mixed-port"];
                return { status: 204 };
            }
        },
        $input: async () => ({ port: "7891" }),
        patchSettings: async () => {
            throw Error("synthetic preference failure");
        },
        setConfData: (value) => commits.push(value),
        $alert: async (options) => alerts.push(options),
        setupComponent() {}
    };
    assert.equal(await workflow.methods.handleEditMixedPort.call(page), false);
    assert.equal(actual, 7890);
    assert.equal(page.port, 7890);
    assert.equal(page.settings.randomMixedPort, true);
    assert.deepEqual(writes, [7891, 7890]);
    assert.deepEqual(commits, []);
    assert.equal(alerts[0].content, "mixedPortSaveFailed");
});
