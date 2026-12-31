"use strict";

const { homeWorkflow, homeProvider } = require("../fixtures/home-workflow");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { randomUUID } = require("node:crypto");
const { mountComponent, Vue } = require("../fixtures/vue-dom");
const Vuex = require("vuex");
const yaml = require("../../main/node_modules/yaml");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const { createSettingsPage } = require("../../main/src/renderer/features/settings/page");
const { assertRendererComposition } = require("../fixtures/assert-renderer-composition");
const { createRendererLanguage } = require("../../main/src/renderer/entry/language-runtime");
const { createSettingsRepository } = require("../../main/src/shared/features/settings/settings-repository");
const {
    SettingsStateController
} = require("../../main/src/renderer/features/application-state/settings-state-controller");
function durableSettings(directory, repository, initial) {
    const context = {
        state: { clashPath: directory, settings: initial },
        commit(_, { obj }) {
            this.state.settings = obj;
        }
    };
    const controller = new SettingsStateController({ repository, clone: structuredClone });
    const patchSettings = ({ obj }) => controller.run(context, "patch", { obj });
    return {
        settings: createSettingsProxy({
            getSettings: () => context.state.settings,
            cloneDeep: structuredClone,
            patchSettings: (obj) => patchSettings({ obj })
        }),
        patchSettings,
        async persisted() {
            await controller.flush();
            return repository.loadAsync(directory);
        },
        flush: () => controller.flush()
    };
}
const { createSettingsProxy } = require("../../main/src/renderer/features/settings/settings-proxy");
const { updateYamlValueAsync } = require("../../main/src/shared/core/storage/yaml-file");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");

const EmptyComponent = {
    render() {
        return Vue.h("span", this.$slots.default?.());
    }
};
const SelectView = {
    props: ["items", "index"],
    emits: ["select"],
    render() {
        return Vue.h(
            "select",
            { value: this.index, onChange: (event) => this.$emit("select", Number(event.target.value)) },
            (Array.isArray(this.items) ? this.items : []).map((item, index) =>
                Vue.h("option", { value: index }, String(item))
            )
        );
    }
};
const Navigator = {
    props: ["list"],
    emits: ["select"],
    render() {
        return Vue.h(
            "nav",
            this.list.map((title, index) => Vue.h("button", { onClick: () => this.$emit("select", index) }, title))
        );
    }
};
const Draggable = {
    props: ["list"],
    render() {
        return Vue.h(
            "div",
            (this.list || []).map((element, index) => this.$slots.item?.({ element, index }))
        );
    }
};
const labels = new Proxy({}, { get: (_target, key) => () => String(key) });

test("macOS keeps saved automatic-upgrade data without presenting an inactive updater switch", () => {
    const { vm, element, unmount } = mountSettings(createPage(), {
        platform: "darwin",
        settings: { silentUpdate: true }
    });
    assert.doesNotMatch(element.textContent, /silentUpdate|automaticUpgrade/);
    assert.match(element.textContent, /checkForUpdate/);
    assert.equal(vm.settings.silentUpdate, true);
    unmount();
});

function createPage(overrides = {}) {
    return createSettingsPage({
        defineComponent,
        cache: { get: () => null, put() {} },
        yaml,
        fs: { writeFileSync() {}, readFileSync: () => Buffer.from(""), existsSync: () => true },
        Vuex,
        SimpleInput: EmptyComponent,
        SelectView,
        SwitchView: EmptyComponent,
        draggable: Draggable,
        Navigator,
        Hint: EmptyComponent,
        defaultBypass: [],
        defaultPac: "",
        getNetworkInterfaces: () => [],
        electron: {
            ipcRenderer: { invoke: async () => "tmp", send() {} },
            clipboard: { writeText() {} },
            shell: { openPath() {} }
        },
        path,
        childProcess: { exec: () => ({ on() {} }) },
        uuid: { v4: () => "uuid" },
        isMacOS: () => false,
        isWindows: () => true,
        logger: { error() {}, warn() {} },
        showMessageBox: async () => ({ response: 0 }),
        updateYaml: async () => {},
        Info: EmptyComponent,
        getWlanInterfaces: () => [],
        getLanguage: () => labels,
        setLanguageIndex() {},
        languageKey: "language",
        renderConnectionDisconnectSettings: () => [],
        ...overrides
    });
}

function mountSettings(page, { platform = "win32", settings = {}, editing = false, owner } = {}) {
    const store = Vuex.createStore({
        state: { app: { settings, confData: {} } },
        getters: { secret: () => "", clashAxiosClient: () => null }
    });
    return mountComponent(
        {
            ...page,
            setup: undefined,
            methods: {
                ...page.methods,
                async patchSettings({ obj }) {
                    Object.assign(this.settings, obj);
                },
                reportSettingsSaveFailure() {
                    throw Error("unexpected persistence failure");
                }
            },
            data() {
                return {
                    ...page.data.call(this),
                    settings,
                    sts: settings,
                    isEditingExternal: editing,
                    isWindows: platform === "win32",
                    isLinux: platform === "linux",
                    isMacOS: platform === "darwin"
                };
            }
        },
        { provide: homeProvider(owner), store }
    );
}

function sectionTitles(element) {
    return Array.from(element.querySelectorAll(".main-setting-section > .title"), (node) => node.textContent);
}

test("settings native file choices and Fake IP cache results use the selected language", async () => {
    let language = 0,
        status = 204;
    const labels = createTranslator(() => language),
        dialogs = [],
        choices = [];
    const page = createPage({
        getLanguage: () => labels,
        showMessageBox: async (options) => {
            dialogs.push(options);
        },
        electron: {
            ipcRenderer: {
                invoke: async (...args) => {
                    choices.push(args);
                    return ["chosen"];
                }
            }
        }
    });
    const context = {
        ...homeWorkflow(),
        clashApi: { flushFakeIpCache: async () => ({ status, data: { message: "core diagnostic" } }) }
    };
    for (language of [0, 1, 0]) {
        status = 204;
        await page.methods.handlerClearFakeIPCache.call(context);
        assert.equal(dialogs.at(-1).message, labels.fakeIPCacheCleared());
        status = 500;
        await page.methods.handlerClearFakeIPCache.call(context);
        assert.equal(dialogs.at(-1).message, labels.fakeIPCacheClearFailed({ reason: "core diagnostic" }));
        for (const file of [true, false]) {
            assert.equal(await page.methods.chooseFileOrPath(file), "chosen");
            const options = choices.at(-1)[2];
            assert.equal(options.title, file ? labels.openFile() : labels.openFolder());
            assert.equal(options.buttonLabel, labels.open());
            assert.deepEqual(options.properties, [file ? "openFile" : "openDirectory"]);
        }
    }
});

test("external editor waiting dialog translates the sentence while keeping the editor name", async () => {
    for (const locale of [0, 1]) {
        const labels = createTranslator(locale);
        const { vm, element, unmount } = mountSettings(createPage({ getLanguage: () => labels }), {
            settings: { editor: 1 },
            editing: true
        });
        assert.ok(element.textContent.includes(labels.externalEditorLaunching({ editor: "Visual Studio Code" })));
        vm.settings = { editor: 2, editorCustomCommand: "notepad.exe private-argument" };
        await Vue.nextTick();
        const custom = element.querySelector(".edit-hint").textContent;
        assert.ok(custom.includes(labels.externalEditorLaunching({ editor: labels.custom() })));
        assert.equal(custom.includes("Sublime Text"), false);
        assert.equal(custom.includes("private-argument"), false);
        unmount();
    }
});

test("Settings navigation matches the visible sections on all platforms and ignores stale indexes", () => {
    for (const platform of ["win32", "linux", "darwin"]) {
        const { vm, element, unmount } = mountSettings(createPage(), { platform });
        const visible = sectionTitles(element);
        assert.deepEqual(Array.from(vm.sections), visible);
        const container = { children: visible.map((_item, i) => ({ offsetTop: i * 200 })), scrollTop: 7 };
        const context = { $refs: { "mixin-scroll-content": container }, $nextTick: (callback) => callback() };
        vm.$options.methods.handleNavigateToGroup.call(context, visible.length - 1);
        assert.equal(container.scrollTop, (visible.length - 1) * 200 - 110);
        assert.doesNotThrow(() => vm.$options.methods.handleNavigateToGroup.call(context, visible.length));
        unmount();
    }
});

test("Security Core Secret changes only after confirmation, preserves configuration, and waits for saving before restart", async (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-secret-settings-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const file = path.join(directory, "config.yaml");
    const previous = randomUUID();
    fs.writeFileSync(file, yaml.stringify({ secret: previous, "mixed-port": 7895, "allow-lan": false }));
    let confirmation = 0,
        generated,
        writes = 0,
        restarts = 0,
        fail = false,
        locks = 0;
    const page = createPage({
        uuid: {
            v4: () => {
                generated = randomUUID();
                return generated;
            }
        },
        showMessageBox: async () => ({ response: confirmation }),
        updateYaml: async (target, key, value) => {
            if (fail) throw new Error("save failed");
            await Promise.resolve();
            await updateYamlValueAsync({ fs, path, yaml, file: target, key, value });
            writes++;
        }
    });
    const model = {
        clashPath: directory,
        ...homeWorkflow({
            runProxyOperation(name, action) {
                assert.equal(name, "core");
                locks++;
                return action();
            }
        }),
        reloadElectron() {
            assert.ok(yaml.parse(fs.readFileSync(file, "utf8")).secret === generated);
            restarts++;
        }
    };
    await page.methods.handleGenerateUUIDSecret.call(model);
    assert.equal(writes, 0);
    assert.equal(restarts, 0);
    assert.equal(locks, 0);
    confirmation = 1;
    await page.methods.handleGenerateUUIDSecret.call(model);
    const saved = yaml.parse(fs.readFileSync(file, "utf8"));
    assert.ok(saved.secret !== previous && saved.secret === generated);
    assert.equal(saved["mixed-port"], 7895);
    assert.equal(saved["allow-lan"], false);
    assert.equal(writes, 1);
    assert.equal(restarts, 1);
    assert.equal(locks, 1);
    fail = true;
    await assert.rejects(page.methods.handleGenerateUUIDSecret.call(model), /save failed/);
    assert.equal(restarts, 1);
});

test("Security certificate exception edits persist through the settings proxy and cancellation preserves them", async (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-exception-settings-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const repository = createSettingsRepository({ fs, path, yaml });
    let cancelled = false;
    const text = "urls:\n  - https://certificate.test/profile.yaml\n";
    const page = createPage();
    const model = {
        edit: page.methods.edit,
        ...durableSettings(directory, repository, { disableLoadingAdsLink: false }),
        async $code() {
            if (cancelled) throw new Error("cancelled");
            return { code: text };
        }
    };
    await page.methods.handleEditUnsafeURLs.call(model);
    assert.equal((await model.persisted()).unsafeURLsText, text);
    assert.equal((await model.persisted()).disableLoadingAdsLink, false);
    cancelled = true;
    await page.methods.handleEditUnsafeURLs.call(model);
    assert.equal((await model.persisted()).unsafeURLsText, text);
});

test("Security compatibility switches require confirmation, persist explicitly and revoke without a restart", async (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-compatibility-settings-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const repository = createSettingsRepository({ fs, path, yaml });
    let response = 0;
    const dialogs = [];
    const page = createPage({
        showMessageBox: async (options) => {
            dialogs.push(options);
            return { response };
        }
    });
    const model = {
        ...durableSettings(directory, repository, await repository.loadAsync(directory)),
        $set(target, key, value) {
            target[key] = value;
        }
    };
    for (const [method, field] of [
        ["handleRemoteProfileParsersChange", "allowRemoteProfileParsers"],
        ["handleHttpExternalLinksChange", "allowHttpExternalLinks"]
    ]) {
        response = 0;
        await page.methods[method].call(model, true);
        assert.equal(model.settings[field], false);
        assert.equal(dialogs.at(-1).cancelId, 0);
        response = 1;
        await page.methods[method].call(model, true);
        assert.equal((await model.persisted())[field], true);
        const count = dialogs.length;
        await page.methods[method].call(model, false);
        assert.equal((await model.persisted())[field], false);
        assert.equal(dialogs.length, count);
    }
});

test("Security editors save scoped exceptions and preserve existing settings on invalid internal or external edits", async (t) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-scoped-settings-"));
    t.after(() => fs.rmSync(directory, { recursive: true, force: true }));
    const repository = createSettingsRepository({ fs, path, yaml });
    let code;
    const dialogs = [];
    const page = createPage({
        showMessageBox: async (options) => {
            dialogs.push(options);
            return { response: 0 };
        },
        externalEditor: { edit: async () => code }
    });
    const model = {
        ...page.methods,
        ...durableSettings(directory, repository, await repository.loadAsync(directory)),
        async $code() {
            return { code };
        }
    };
    for (const editor of [0, 1]) {
        model.settings.editor = editor;
        await model.flush();
        for (const [method, field, valid, invalid] of [
            [
                "handleEditUnsafeOrigins",
                "unsafeURLOriginsText",
                "origins:\n  - https://trusted.test:8443\n",
                "origins:\n  - https://*.trusted.test\n"
            ],
            [
                "handleEditDownloadExceptions",
                "profileDownloadExceptionsText",
                "exceptions:\n  - url: https://trusted.test/profile\n    maxSizeMiB: 64\n",
                "exceptions:\n  - url: https://trusted.test/profile\n    maxSizeMiB: 0\n"
            ]
        ]) {
            code = valid;
            await page.methods[method].call(model);
            assert.equal((await model.persisted())[field], valid);
            code = invalid;
            await page.methods[method].call(model);
            assert.equal((await model.persisted())[field], valid);
            assert.equal(dialogs.at(-1).type, "error");
            assert.equal(model.isEditingExternal, false);
            code = "";
            await page.methods[method].call(model);
            assert.equal(
                (await model.persisted())[field],
                "",
                "clearing an exception must revoke it without retaining the old setting"
            );
        }
    }
});

test("language dropdown updates page text, saved settings and tray without a window reload", async () => {
    const calls = [],
        storage = new Map([["language", 0]]);
    const cache = { get: (key) => storage.get(key) ?? null, put: (key, value) => storage.set(key, value) };
    const modifyState = Vue.reactive({ language: 0 });
    const language = createRendererLanguage({
        modifyState,
        cache,
        ipcRenderer: { invoke: async (...args) => calls.push(args) }
    });
    const { vm, element, unmount } = mountSettings(createPage({ ...language, cache }), {
        settings: { language: 0, draft: "keep this edit" }
    });
    const selection = () =>
        Array.from(element.querySelectorAll("select")).find((node) => node.options[0]?.text === "简体中文");
    const choose = (value) => {
        selection().value = String(value);
        selection().dispatchEvent(new Event("change"));
    };
    assert.equal(selection().value, "0");
    assert.deepEqual(vm.sections, sectionTitles(element));
    assert.equal(vm.sections[0], "安全");
    assert.equal(vm.sections.length, 17);
    choose(1);
    await new Promise(setImmediate);
    await Vue.nextTick();
    assert.match(element.textContent, /Settings/);
    assert.equal(selection().value, "1");
    assert.equal(vm.settings.language, 1);
    assert.equal(vm.settings.draft, "keep this edit");
    assert.equal(cache.get("language"), 1);
    assert.deepEqual(vm.sections, sectionTitles(element));
    assert.equal(vm.sections[0], "Security");
    choose(1);
    choose(0);
    await new Promise(setImmediate);
    await Vue.nextTick();
    assert.match(element.textContent, /设置/);
    assert.deepEqual(vm.sections, sectionTitles(element));
    assert.deepEqual(calls, [
        ["cfw-language", 1],
        ["cfw-language", 0]
    ]);
    unmount();
});

test("Settings navigator binds the scrolling action and default tray style exposes delay controls", async () => {
    const { vm, element, unmount } = mountSettings(createPage());
    const renderedText = element.textContent;
    for (const label of [
        "trustedCertificateOrigins",
        "profileDownloadExceptions",
        "allowRemoteProfileParsers",
        "allowHttpExternalLinks"
    ]) {
        assert.ok(renderedText.includes(label), `Security control must render its label: ${label}`);
    }
    assert.match(renderedText, /showTrayProxyDelayIndicator/);
    const container = vm.$refs["mixin-scroll-content"];
    Object.defineProperty(container.children[1], "offsetTop", { value: 950 });
    element.querySelectorAll("nav button")[1].click();
    await Vue.nextTick();
    assert.equal(container.scrollTop, 840);
    unmount();
});

test("Settings page: extracted owner includes its local controls and production scope", () => {
    const page = createPage();
    assert.equal(page.__scopeId, "data-v-fc0cd1de");
    assert.equal(page.components.Section.__scopeId, "data-v-18adce47");
    assert.equal(page.components.KeyCapture.__scopeId, "data-v-2ddf36e7");
    assert.equal(page.components.MoreHint.__scopeId, "data-v-6a8f4af4");
    assert.equal(page.components.TrayOrder.__scopeId, "data-v-40749f51");
});

test("Settings page: core selection changes only when needed and restarts through its injected operation owner", async () => {
    const messages = [];
    const page = createPage({ electron: { ipcRenderer: { send: (...args) => messages.push(args) } } });
    let restarts = 0,
        modes = [];
    const context = {
        settings: { proxyCore: "clash" },
        async patchSettings({ obj }) {
            this.settings = { ...this.settings, ...obj };
        },
        $set(target, key, value) {
            target[key] = value;
        },
        refreshCore: page.methods.refreshCore,
        ...homeWorkflow({
            mode: "script",
            runProxyOperation: (_name, action) => action(),
            async switchMode(mode) {
                modes.push(mode);
                this.mode = mode;
            },
            async handlerRestartClash() {
                restarts++;
            }
        })
    };
    await page.methods.handleProxyCoreChange.call(context, 1);
    assert.equal(context.settings.proxyCore, "mihomo");
    assert.deepEqual(modes, ["rule"]);
    assert.deepEqual(messages, [["core-type-changed", "mihomo"]]);
    assert.equal(restarts, 1);
    await page.methods.handleProxyCoreChange.call(context, 1);
    assert.equal(restarts, 1);
});

test("core switch compatibility preview checks the target core before mode, preference or restart changes", async () => {
    const { reviewCoreChange } = require("../../main/src/renderer/features/profiles/core-change-review");
    const changes = [],
        prompts = [];
    const state = {
        profiles: { files: [{ time: "local.yml" }], index: 0 },
        profilesPath: "virtual",
        settings: { proxyCore: "clash", mixinType: 1, mixinCode: "throw Error('private-script')" },
        isMixinEnable: true,
        isTunEnable: true
    };
    const labels = createTranslator(1);
    let decision = 0;
    const page = createPage({
        getLanguage: () => labels,
        reviewCore: (core) =>
            reviewCoreChange(core, {
                state,
                platform: "win32",
                labels,
                yaml,
                hash: () => "unused",
                buildTunConfig: (_settings, _platform, selected) => {
                    assert.equal(selected, "mihomo");
                    return { tun: { enable: true } };
                },
                repository: {
                    readProfile: async () =>
                        yaml.stringify({
                            tun: { mtu: 1420 },
                            "proxy-groups": [{ name: "private-group", type: "relay", proxies: ["DIRECT"] }]
                        })
                }
            }),
        electron: { ipcRenderer: { send: () => changes.push("send") } }
    });
    const context = {
        settings: state.settings,
        $select: async (options) => {
            prompts.push(options);
            return [decision];
        },
        patchSettings: async () => changes.push("settings"),
        ...homeWorkflow({
            mode: "script",
            runProxyOperation: (_name, action) => action(),
            switchMode: async () => changes.push("mode"),
            handlerRestartClash: async () => changes.push("restart")
        })
    };
    assert.equal(await page.methods.handleProxyCoreChange.call(context, 1), false);
    assert.deepEqual(changes, []);
    assert.match(prompts[0].message, /relay/);
    assert.match(prompts[0].message, /tun\.mtu/);
    assert.match(prompts[0].message, /JavaScript Mixin/);
    assert.doesNotMatch(JSON.stringify(prompts), /private/);
    decision = 1;
    await page.methods.handleProxyCoreChange.call(context, 1);
    assert.deepEqual(changes, ["mode", "settings", "send", "restart"]);
});

test("Settings page: Script shortcut control follows the selected core", () => {
    const page = createPage();
    const visible = (core) =>
        page.computed.scriptModeVisible.call({
            $store: { state: { app: { settings: { proxyCore: core } } } }
        });
    assert.equal(visible("clash"), true);
    assert.equal(visible("mihomo"), false);
});

test("Settings page: Enhanced Tray text asset is independent of routing Script mode", () => {
    const page = createPage();
    const { element, unmount } = mountComponent(page.components.TrayOrder, { props: { arr: [["text"], ["status"]] } });
    assert.ok(element.querySelector('img[src="static/imgs/tray-text.png"]'));
    assert.equal(Object.hasOwn(page.components.TrayOrder.props, "proxyCore"), false);
    unmount();
});

test("Settings page opens only named native logs without renderer filesystem access", async () => {
    const kinds = [];
    const page = createPage({ openApplicationLog: async (kind) => kinds.push(kind) });
    await page.methods.handleOpenActionScriptsConsoleFile();
    await page.methods.handleOpenConsoleFile();
    await page.methods.handleOpenGUILog();
    assert.deepEqual(kinds, ["script", "parser", "gui"]);
});

test("Settings page: production entry delegates to the named factory", () => {
    assertRendererComposition("createSettingsPage", [
        "createSettingsPageComponents",
        "createSettingsPageOptions",
        "createSettingsPageRender"
    ]);
});

test("compiled Settings fragments retain page refs, scope and previously delivered network guards", async () => {
    const controls = [];
    const SwitchView = {
        props: ["on"],
        emits: ["change"],
        mounted() {
            controls.push(this);
        },
        render() {
            return Vue.h("button", String(this.on));
        }
    };
    const SimpleInput = {
        props: ["value"],
        render() {
            return Vue.h("input", { value: this.value });
        }
    };
    const owner = Vue.reactive({ proxyBusy: false });
    const f = mountSettings(createPage({ SwitchView, SimpleInput }), { settings: { randomMixedPort: false }, owner });
    const input = f.vm.$refs.profilePathInput;
    assert.ok(input && input.$el.tagName === "INPUT", "profile folder ref belongs to the page workflow");
    assert.equal(input.$el.getAttribute("data-v-fc0cd1de"), "");
    const control = controls.find((vm) => vm.$.vnode.key === "randomMixedPort");
    assert.ok(control);
    const delivered = control.$.vnode.props.onChange;
    owner.proxyBusy = true;
    await Vue.nextTick();
    delivered(true);
    assert.equal(
        f.vm.settings.randomMixedPort,
        false,
        "a previously delivered model callback reads the current operation lock"
    );
    owner.proxyBusy = false;
    await Vue.nextTick();
    delivered(true);
    assert.equal(f.vm.settings.randomMixedPort, true);
    assert.equal(f.vm.$refs.profilePathInput, input);
    f.unmount();
});
