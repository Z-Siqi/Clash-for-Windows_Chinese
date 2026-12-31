"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { mountComponent, Vue } = require("../fixtures/vue-dom");
const Vuex = require("vuex");
const yaml = require("../../main/node_modules/yaml");
const {
    SettingsStateController
} = require("../../main/src/renderer/features/application-state/settings-state-controller");
const { createSettingsRepository } = require("../../main/src/shared/features/settings/settings-repository");
const cloneDeep = require("../../main/node_modules/lodash/cloneDeep");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { renderConnectionDisconnectSettings } = require("../../main/src/renderer/features/connections/settings-view");
const { rendererComponents } = require("../fixtures/renderer-components");
const { createHomeWorkflowCapabilities } = require("../../main/src/renderer/features/home/workflow-capabilities");

const { createSettingsPage } = require("../../main/src/renderer/features/settings/page");

const settingsFeatureRoot = path.resolve(__dirname, "../../main/src/renderer/features/settings");

const CANONICAL_SECTIONS = [
    ["security", "security-section.js", "renderSecuritySection"],
    ["general", "general-section.js", "renderGeneralSection"],
    ["appearance", "appearance-section.js", "renderAppearanceSection"],
    ["sysProxy", "system-proxy-section.js", "renderSystemProxySection"],
    ["mixin", "mixin-section.js", "renderMixinSection"],
    ["proxies", "proxies-section.js", "renderProxiesSection"],
    ["connections", "connections-section.js", "renderConnectionsSection"],
    ["providers", "providers-section.js", "renderProvidersSection"],
    ["outbound", "outbound-section.js", "renderOutboundSection"],
    ["childProcesses", "child-processes-section.js", "renderChildProcessesSection"],
    ["profiles", "profiles-section.js", "renderProfilesSection"],
    ["logs", "logs-section.js", "renderLogsSection"],
    ["ssid", "ssid-section.js", "renderSsidSection"],
    ["actions", "actions-section.js", "renderActionsSection"],
    ["shortcut", "shortcuts-section.js", "renderShortcutsSection"],
    ["settingsEditor", "editor-section.js", "renderEditorSection"],
    ["cache", "cache-section.js", "renderCacheSection"],
    ["experimentalFeatures", "experimental-section.js", "renderExperimentalSection"]
];

function createDefaultSettings(overrides = {}) {
    return {
        disableLoadingAdsLink: false,
        allowRemoteProfileParsers: false,
        allowHttpExternalLinks: false,
        proxyCore: "mihomo",
        editor: 0,
        editorCustomCommand: "",
        showNotifications: true,
        hideAfterStartup: false,
        randomControllerPort: true,
        randomMixedPort: false,
        lightweightMode: false,
        checkForUpdates: true,
        showNewVersionIcon: true,
        language: 0,
        theme: 0,
        systemTheme: false,
        fontFamily: "",
        titleBarText: "",
        runTimeFormat: "hh : mm : ss",
        useSystemEmoji: false,
        useModeIcons: false,
        iconDefault: "",
        iconSystemProxy: "",
        hideTrayIcon: false,
        trayProxiesStyle: 0,
        showTrayProxyDelayIndicator: true,
        trayOrders: [["status"], ["text"]],
        trayText: "",
        trayScriptPath: "",
        trayScriptInterval: 60,
        trayColorForeground: "",
        trayColorTransparent: false,
        systemProxyTypeIndex: 0,
        innerServerPort: "",
        specifyHttpProxyProtocol: false,
        staticSystemProxyHost: "127.0.0.1",
        mixinType: 0,
        proxyItemWidth: "290",
        proxyMiniListWidth: "100",
        proxyOrder: 0,
        proxyDelayType: 0,
        latencyUrl: "https://www.gstatic.com/generate_204",
        latencyTimeout: 3000,
        showProxyFilter: true,
        hideUnselectableGroup: false,
        allowRemoteGroupIcons: false,
        connProxy: 0,
        connProfile: true,
        connMode: true,
        connProxyDisconnect: true,
        connShowProcess: true,
        connChainType: 0,
        editProfileWithCFWEditor: true,
        interfaceName: "",
        selectAfterUpdated: true,
        updateProfileThroughClashProxy: false,
        logPreloadLineCount: 30,
        logRetentionDays: 7,
        actionScriptsEnabled: true,
        shortcutSystemProxy: "",
        shortcutTun: "",
        shortcutMixin: "",
        shortcutGlobalMode: "",
        shortcutRuleMode: "",
        shortcutDirectMode: "",
        shortcutScriptMode: "",
        shortcutShowHideDashboard: "",
        shortcutRunTrayScript: "",
        editorFontSize: 13,
        enableDHCPServer: false,
        ...overrides
    };
}

function mountSettingsView({
    platform = "win32",
    locale = 1,
    proxyBusy = false,
    secret = "",
    detectedInterfaceName = "",
    pacRuntimePort = 0,
    settings = createDefaultSettings({ language: locale }),
    overrides = {},
    saveSettings = async () => {}
} = {}) {
    const shared = rendererComponents({ locale });
    const labels = createTranslator(() => locale);
    const storage = new Map([["language", locale]]);
    const cache = { get: (key) => storage.get(key) ?? null, put: (key, value) => storage.set(key, value) };
    const languageChanges = [],
        persistenceFailures = [];
    const settingsOwner = new SettingsStateController({
        clone: cloneDeep,
        repository: { loadAsync: async () => settings, saveAsync: (_home, value) => saveSettings(value) }
    });
    const Component = createSettingsPage({
        defineComponent,
        cache,
        yaml,
        fs: { writeFileSync() {}, readFileSync: () => Buffer.from(""), existsSync: () => true },
        Vuex,
        SimpleInput: shared["simple-input"],
        SelectView: shared["select-view"],
        SwitchView: shared.toggle,
        draggable: { name: "draggable", render: () => Vue.h("div") },
        Navigator: shared.navigator,
        Hint: shared.hint,
        Info: shared["info-icon"],
        defaultBypass: [],
        defaultPac: "",
        getNetworkInterfaces: async () => [],
        electron: {
            ipcRenderer: { invoke: async () => null, send() {} },
            clipboard: { writeText() {} },
            shell: { openPath() {} }
        },
        path,
        childProcess: { exec: () => ({ on() {} }) },
        externalEditor: { edit: async () => "", cancel() {} },
        profileDirectory: { isBusy: () => false, prepare: async () => ({ unchanged: true }) },
        openApplicationLog: async () => {},
        uuid: { v4: () => "00000000-0000-4000-8000-000000000000" },
        isMacOS: () => platform === "darwin",
        isWindows: () => platform === "win32",
        logger: { error() {}, warn() {} },
        showMessageBox: async () => ({ response: 0 }),
        updateYaml: async () => {},
        getWlanInterfaces: async () => [],
        getLanguage: () => labels,
        setLanguageIndex: (index) => {
            storage.set("language", index);
            languageChanges.push(index);
        },
        languageKey: "language",
        renderConnectionDisconnectSettings,
        ...overrides
    });

    const store = Vuex.createStore({
        state: {
            app: {
                detectedInterfaceName,
                innerServerPort: pacRuntimePort,
                clashPath: "/tmp/cfw",
                confData: {},
                settings: settings || { proxyCore: "mihomo" }
            }
        },
        getters: {
            clashAxiosClient: () => null,
            secret: () => secret
        }
    });
    const parent = Vue.reactive({ proxyBusy });
    let root;
    const { vm, element, unmount } = mountComponent(
        {
            ...Component,
            setup: undefined,
            methods: {
                ...Component.methods,
                patchSettings(payload) {
                    const host = this;
                    return settingsOwner.run(
                        {
                            state: {
                                clashPath: "isolated-home",
                                get settings() {
                                    return host.settings;
                                }
                            },
                            commit(_name, { obj }) {
                                host.settings = obj;
                                host.sts = obj;
                                store.state.app.settings = obj;
                            }
                        },
                        "patch",
                        payload
                    );
                },
                reportSettingsSaveFailure() {
                    persistenceFailures.push("CFW_SETTINGS_PERSIST_FAILED");
                }
            },
            data() {
                return {
                    ...Component.data.call(this),
                    settings,
                    sts: settings,
                    isWindows: platform === "win32",
                    isMacOS: platform === "darwin",
                    isLinux: platform === "linux"
                };
            },
            render() {
                return (root = Component.render.call(this));
            }
        },
        { store, provide: createHomeWorkflowCapabilities(parent), globals: { $removeEmoji: (value) => value } }
    );
    return {
        Component,
        vm,
        element,
        get root() {
            return root;
        },
        parent,
        labels,
        languageChanges,
        persistenceFailures,
        destroy: unmount
    };
}

function collectNodes(vnode) {
    if (!vnode || typeof vnode !== "object") return [];
    const children = Array.isArray(vnode.children) ? vnode.children : vnode.children?.default?.() || [];
    return [vnode, ...children.flatMap(collectNodes)];
}

function collectVisibleSections(mounted) {
    return collectNodes(mounted.root).filter((node) => node.type === mounted.Component.components.Section);
}

function modelExpression(node) {
    if (typeof node.key !== "string") return;
    return node.key === "profilePathDraft" ? node.key : `settings.${node.key}`;
}

function modelNode(nodes, key) {
    return nodes.find((node) => modelExpression(node) === key);
}

function modelCallback(node) {
    return node.props.onChange || node.props.onSelect || node.props.onDrag;
}

test("Settings render decomposition delegates each category to its canonical section module", () => {
    const { visibleSettingsSections } = require(path.join(settingsFeatureRoot, "section-registry"));
    const registered = visibleSettingsSections({ isWindows: true, isMacOS: true });
    const sectionsDir = path.join(settingsFeatureRoot, "sections");
    const actualFiles = fs
        .readdirSync(sectionsDir)
        .filter((name) => name.endsWith(".js"))
        .sort();
    assert.deepEqual(actualFiles, CANONICAL_SECTIONS.map(([, file]) => file).sort());
    assert.deepEqual(
        registered.map((section) => section.label),
        CANONICAL_SECTIONS.map(([label]) => label)
    );

    for (const [label, file, exportName] of CANONICAL_SECTIONS) {
        const mod = require(path.join(sectionsDir, file));
        assert.equal(typeof mod[exportName], "function", `${file} must export ${exportName}`);
        assert.equal(registered.find((section) => section.label === label)?.render, mod[exportName]);
    }
});

test("each visible Settings section has one renderer and its own labels in both bundled locales", () => {
    const catalog = require(path.join(settingsFeatureRoot, "section-catalog"));
    const registry = require(path.join(settingsFeatureRoot, "section-registry"));
    const locales = [
        require("../../main/src/shared/core/i18n/locales/zh-CN.json"),
        require("../../main/src/shared/core/i18n/locales/en-US.json")
    ];
    for (const platform of ["linux", "darwin", "win32"]) {
        const view = { isWindows: platform === "win32", isMacOS: platform === "darwin" };
        const metadata = catalog.visibleSettingsSections(view);
        const sections = registry.visibleSettingsSections(view);
        assert.deepEqual(
            sections.map((item) => item.label),
            metadata.map((item) => item.label)
        );
        assert.equal(new Set(sections.map((item) => item.label)).size, sections.length);
        assert.equal(new Set(sections.map((item) => item.render)).size, sections.length);
        for (const { label, render } of sections) {
            assert.equal(typeof render, "function");
            for (const locale of locales) {
                // A missing translation can otherwise pass through the fallback language.
                assert.ok(Object.hasOwn(locale, label), label);
                assert.equal(typeof locale[label], "string", label);
                assert.ok(locale[label].trim(), label);
            }
        }
    }
});

test("Settings sections preserve exact category order, scoped styles, and slot filtering across platforms and locales", () => {
    for (const locale of [0, 1]) {
        for (const platform of ["win32", "darwin", "linux"]) {
            const mounted = mountSettingsView({ platform, locale });
            try {
                assert.ok(mounted.element.querySelector(".main-setting-view[data-v-fc0cd1de]"));
                assert.equal(mounted.Component.components.Section.__scopeId, "data-v-18adce47");
                assert.equal(mounted.Component.components.KeyCapture.__scopeId, "data-v-2ddf36e7");
                assert.equal(mounted.Component.components.MoreHint.__scopeId, "data-v-6a8f4af4");
                assert.equal(mounted.Component.components.Separator.__scopeId, "data-v-26bdfd95");
                assert.equal(mounted.Component.components.TrayOrder.__scopeId, "data-v-40749f51");

                const expectedKeys = CANONICAL_SECTIONS.map(([key]) => key).filter(
                    (key) =>
                        (key !== "experimentalFeatures" || platform === "darwin") &&
                        (key !== "sysProxy" || platform !== "linux")
                );
                const expectedTitles = expectedKeys.map((key) => mounted.labels[key]());

                const visibleSections = mounted.element.querySelectorAll(
                    ".main-setting-section[data-v-18adce47] > .title"
                );
                assert.deepEqual(
                    Array.from(visibleSections, (title) => title.textContent),
                    expectedTitles
                );
                assert.deepEqual(Array.from(mounted.vm.sections), expectedTitles);

                const navigator = collectNodes(mounted.root).find(
                    (node) => node.type === mounted.Component.components.Navigator
                );
                assert.deepEqual(navigator.props.list, expectedTitles);
                assert.equal(navigator.props.onSelect, mounted.vm.handleNavigateToGroup);

                // Verify Section's own slot behavior collapses empty sections (e.g. Experimental on Windows/Linux).
                const emptySection = mountComponent(mounted.Component.components.Section, {
                    props: { title: "Empty" }
                });
                assert.equal(emptySection.element.children.length, 0);
                emptySection.unmount();
            } finally {
                mounted.destroy();
            }
        }
    }
});

test("Settings sections preserve every control model expression in exact document order", () => {
    const mounted = mountSettingsView({
        platform: "win32",
        settings: createDefaultSettings({
            proxyCore: "clash",
            editor: 2,
            systemTheme: false,
            useModeIcons: false,
            trayProxiesStyle: 0,
            trayText: "",
            trayScriptPath: "C:/tray.ps1",
            systemProxyTypeIndex: 0
        })
    });
    try {
        const sections = collectVisibleSections(mounted);
        const expressionsBySection = Object.fromEntries(
            sections.map((sec) => [
                sec.props.title,
                collectNodes(sec)
                    .map((node) => modelExpression(node))
                    .filter(Boolean)
            ])
        );

        assert.deepEqual(expressionsBySection, {
            [mounted.labels.security()]: [
                "settings.disableLoadingAdsLink",
                "settings.allowRemoteProfileParsers",
                "settings.allowHttpExternalLinks"
            ],
            [mounted.labels.general()]: [
                "settings.proxyCore",
                "settings.editor",
                "settings.editorCustomCommand",
                "settings.showNotifications",
                "settings.hideAfterStartup",
                "settings.randomControllerPort",
                "settings.randomMixedPort",
                "settings.lightweightMode",
                "settings.checkForUpdates",
                "settings.showNewVersionIcon",
                "settings.language"
            ],
            [mounted.labels.appearance()]: [
                "settings.theme",
                "settings.systemTheme",
                "settings.fontFamily",
                "settings.titleBarText",
                "settings.runTimeFormat",
                "settings.useSystemEmoji",
                "settings.useModeIcons",
                "settings.iconDefault",
                "settings.iconSystemProxy",
                "settings.hideTrayIcon",
                "settings.trayProxiesStyle",
                "settings.showTrayProxyDelayIndicator",
                "settings.trayOrders",
                "settings.trayText",
                "settings.trayScriptPath",
                "settings.trayScriptInterval",
                "settings.trayColorForeground",
                "settings.trayColorTransparent"
            ],
            [mounted.labels.sysProxy()]: [
                "settings.systemProxyTypeIndex",
                "settings.specifyHttpProxyProtocol",
                "settings.staticSystemProxyHost"
            ],
            [mounted.labels.mixin()]: ["settings.mixinType"],
            [mounted.labels.proxies()]: [
                "settings.proxyItemWidth",
                "settings.proxyMiniListWidth",
                "settings.proxyOrder",
                "settings.proxyDelayType",
                "settings.latencyUrl",
                "settings.latencyTimeout",
                "settings.showProxyFilter",
                "settings.hideUnselectableGroup",
                "settings.allowRemoteGroupIcons"
            ],
            [mounted.labels.connections()]: [
                "settings.connProxy",
                "settings.connProfile",
                "settings.connMode",
                "settings.connProxyDisconnect",
                "settings.connShowProcess",
                "settings.connChainType"
            ],
            [mounted.labels.providers()]: ["settings.editProfileWithCFWEditor"],
            [mounted.labels.outbound()]: [],
            [mounted.labels.childProcesses()]: [],
            [mounted.labels.profiles()]: [
                "profilePathDraft",
                "settings.selectAfterUpdated",
                "settings.updateProfileThroughClashProxy"
            ],
            [mounted.labels.logs()]: ["settings.logPreloadLineCount", "settings.logRetentionDays"],
            [mounted.labels.ssid()]: [],
            [mounted.labels.actions()]: ["settings.actionScriptsEnabled"],
            [mounted.labels.shortcut()]: [
                "settings.shortcutSystemProxy",
                "settings.shortcutTun",
                "settings.shortcutMixin",
                "settings.shortcutGlobalMode",
                "settings.shortcutRuleMode",
                "settings.shortcutDirectMode",
                "settings.shortcutScriptMode",
                "settings.shortcutShowHideDashboard",
                "settings.shortcutRunTrayScript"
            ],
            [mounted.labels.settingsEditor()]: ["settings.editorFontSize"],
            [mounted.labels.cache()]: []
        });
    } finally {
        mounted.destroy();
    }
});

test("log retention commits whole days only on blur or Enter, independently of the Logs page preload", async () => {
    for (const locale of [0, 1]) {
        const mounted = mountSettingsView({ locale });
        try {
            const { element, labels, vm } = mounted;
            const input = element.querySelector(`input[aria-label="${labels.logRetention()}"]`);
            const edit = async (value) => {
                input.focus();
                input.value = value;
                input.dispatchEvent(new Event("input", { bubbles: true }));
                await Vue.nextTick();
            };
            assert.equal(input.value, "7");
            assert.equal(input.min, "1");
            assert.equal(
                element.querySelector(".log-retention .info-icon-main .content").textContent,
                labels.logRetentionDescribe({ days: 7 })
            );
            assert.equal(input.parentElement.querySelector(".suffix").textContent, labels.logRetentionUnit());
            await edit("1");
            if (!locale) await new Promise((resolve) => setTimeout(resolve, 550));
            assert.equal(vm.settings.logRetentionDays, 7, "a partial edit must never trigger a purge");
            await edit("14");
            input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
            await Vue.nextTick();
            assert.equal(vm.settings.logRetentionDays, 14);
            for (const invalid of ["", "0", "-1", "1.5", "2e3", "9007199254740992"]) {
                await edit(invalid);
                assert.equal(input.getAttribute("aria-invalid"), "true");
                assert.equal(
                    input.parentElement.querySelector('[role="alert"]').textContent,
                    labels.logRetentionInvalid()
                );
                input.blur();
                await Vue.nextTick();
                assert.equal(input.value, "14");
                assert.equal(vm.settings.logRetentionDays, 14);
            }
            await edit("1");
            input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
            await Vue.nextTick();
            assert.equal(input.value, "14");
            await edit("3");
            input.blur();
            await Vue.nextTick();
            assert.equal(vm.settings.logRetentionDays, 3);
            await edit("1");
            input.blur();
            await Vue.nextTick();
            assert.equal(vm.settings.logRetentionDays, 1);
            assert.equal(input.parentElement.querySelector(".suffix").textContent, locale ? "day" : "天");
            assert.equal(vm.settings.logPreloadLineCount, 30);
        } finally {
            mounted.destroy();
        }
    }
});

test("Settings conditional controls react accurately to platform, core, PAC, tray, and secret state", () => {
    const uninitialized = mountSettingsView({ settings: null });
    try {
        assert.equal(uninitialized.vm.$refs["mixin-scroll-content"], undefined);
        assert.ok(
            collectNodes(uninitialized.root).some((node) => node.type === uninitialized.Component.components.Navigator)
        );
    } finally {
        uninitialized.destroy();
    }

    const pacView = mountSettingsView({
        platform: "win32",
        secret: "",
        detectedInterfaceName: "Ethernet 0",
        pacRuntimePort: 17890,
        settings: createDefaultSettings({
            proxyCore: "mihomo",
            editor: 0,
            systemTheme: true,
            useModeIcons: true,
            trayProxiesStyle: 2,
            trayText: "Status Text",
            trayScriptPath: "C:/ignored.ps1",
            systemProxyTypeIndex: 1,
            actionScriptsEnabled: undefined
        })
    });
    try {
        const nodes = collectNodes(pacView.root);
        const expressions = new Set(nodes.map((node) => modelExpression(node)).filter(Boolean));

        assert.equal(expressions.has("settings.editorCustomCommand"), false);
        assert.equal(expressions.has("settings.theme"), false);
        assert.equal(expressions.has("settings.iconDefault"), false);
        assert.equal(expressions.has("settings.iconSystemProxy"), false);
        assert.equal(expressions.has("settings.showTrayProxyDelayIndicator"), false);
        assert.equal(expressions.has("settings.trayScriptPath"), false);
        assert.equal(expressions.has("settings.trayScriptInterval"), false);
        assert.equal(expressions.has("settings.specifyHttpProxyProtocol"), false);
        assert.equal(expressions.has("settings.shortcutScriptMode"), false);
        assert.equal(expressions.has("settings.innerServerPort"), true);

        const pacPortInput = modelNode(nodes, "settings.innerServerPort");
        const validate = pacPortInput.props.validate;
        assert.equal(validate(""), "");
        assert.equal(validate("7890"), "");
        assert.equal(validate("0"), pacView.labels.invalidPort());
        assert.equal(validate("65536"), pacView.labels.invalidPort());

        const runtimeStatus = pacView.element.querySelector('[role="status"]');
        assert.ok(runtimeStatus, "active PAC runtime port must render status element");
        assert.equal(runtimeStatus.textContent, pacView.labels.pacCurrentPort({ port: 17890 }));

        const warningIcon = Array.from(pacView.element.querySelectorAll(".icon")).find((element) =>
            element.classList.contains("text-[#FFAD00]")
        );
        assert.equal(warningIcon?.textContent, "warning");

        const detectedHint = nodes.find((node) => node.props?.class === "interface-hint");
        assert.equal(detectedHint.props.clickable, false);
        assert.match(detectedHint.props.text, /Ethernet 0/);

        const actionScriptsToggle = modelNode(nodes, "settings.actionScriptsEnabled");
        assert.equal(actionScriptsToggle.props.on, true);
    } finally {
        pacView.destroy();
    }
});

test("Settings model callbacks, header buttons, and section actions wire to the expected handlers", async () => {
    const mounted = mountSettingsView({
        platform: "darwin",
        secret: "non-empty-secret",
        settings: createDefaultSettings({
            proxyCore: "clash",
            editor: 2,
            trayText: "",
            trayScriptPath: "/usr/local/bin/tray.sh",
            enableDHCPServer: false
        })
    });
    try {
        const invoked = [];
        const trackedMethods = [
            "handleReset",
            "handleGenerateUUIDSecret",
            "handleEditUnsafeURLs",
            "handleEditUnsafeOrigins",
            "handleEditDownloadExceptions",
            "handleOpenGUILog",
            "handleOpenGUIDataFolder",
            "handleSelectTrayScriptPath",
            "handleTrayScriptManualRun",
            "handleEditBypass",
            "handleEditMixinYAML",
            "handleEditMixinJS",
            "handleSelectInterface",
            "handleEditChildProcess",
            "handleEditProfileParsers",
            "handleOpenConsoleFile",
            "handleChooseProfilePath",
            "handleSaveProfilePath",
            "handleEditHeaders",
            "handleEditSSIDStrategy",
            "handleFetchCurrentSSID",
            "handleEditActionScripts",
            "handleOpenActionScriptsConsoleFile",
            "handlerClearFakeIPCache",
            "cancelExternalEdit",
            "handleProxyCoreChange",
            "handleRemoteProfileParsersChange",
            "handleHttpExternalLinksChange"
        ];
        for (const methodName of trackedMethods) {
            mounted.vm[methodName] = (...args) => invoked.push([methodName, ...args]);
        }
        const quitCalls = [];
        mounted.vm.handleQuit = (cleanupDone = false) => quitCalls.push(cleanupDone);
        mounted.vm.isEditingExternal = true;

        await Vue.nextTick();
        const nodes = collectNodes(mounted.root);

        // Verify Quit does not accidentally forward a truthy MouseEvent as Force Quit's cleanupDone flag.
        mounted.element.querySelector(".btn-force-quit").click();
        mounted.element.querySelector(".btn-quit").click();
        assert.deepEqual(quitCalls, [true, false]);

        mounted.element.querySelector(".title > .btns > .btn").click();

        mounted.element.querySelector(".edit-hint > .btn").click();

        for (const hintNode of nodes.filter((node) => node.type === mounted.Component.components.MoreHint)) {
            hintNode.props?.onClick?.();
        }

        const expectedClicks = [
            "handleReset",
            "cancelExternalEdit",
            "handleGenerateUUIDSecret",
            "handleEditUnsafeURLs",
            "handleEditUnsafeOrigins",
            "handleEditDownloadExceptions",
            "handleOpenGUILog",
            "handleOpenGUIDataFolder",
            "handleSelectTrayScriptPath",
            "handleTrayScriptManualRun",
            "handleEditBypass",
            "handleEditMixinYAML",
            "handleEditMixinJS",
            "handleSelectInterface",
            "handleEditChildProcess",
            "handleEditProfileParsers",
            "handleOpenConsoleFile",
            "handleChooseProfilePath",
            "handleSaveProfilePath",
            "handleEditHeaders",
            "handleEditSSIDStrategy",
            "handleFetchCurrentSSID",
            "handleEditActionScripts",
            "handleOpenActionScriptsConsoleFile",
            "handlerClearFakeIPCache"
        ];
        assert.deepEqual(
            invoked.map(([name]) => name),
            expectedClicks
        );

        assert.ok(
            mounted.vm.$refs.profilePathInput,
            "Profiles section must retain ref='profilePathInput' for blur-before-save"
        );
        const profileInput = modelNode(nodes, "profilePathDraft");
        modelCallback(profileInput)("/tmp/custom-profiles");
        assert.equal(mounted.vm.profilePathDraft, "/tmp/custom-profiles");

        const dhcpSwitch = modelNode(nodes, "settings.enableDHCPServer");
        modelCallback(dhcpSwitch)(true);
        assert.equal(mounted.vm.settings.enableDHCPServer, true);

        const fontSizeInput = modelNode(nodes, "settings.editorFontSize");
        modelCallback(fontSizeInput)(16);
        assert.equal(mounted.vm.settings.editorFontSize, 16);

        const languageSelect = modelNode(nodes, "settings.language");
        await modelCallback(languageSelect)(0);
        assert.equal(mounted.vm.settings.language, 0);
        assert.deepEqual(mounted.languageChanges, [0]);
    } finally {
        mounted.destroy();
    }
});

test("Settings render preserves proxyBusy operation guards across decomposed sections", () => {
    const mounted = mountSettingsView({
        platform: "win32",
        proxyBusy: true,
        settings: createDefaultSettings()
    });
    try {
        const nodes = collectNodes(mounted.root);
        const byExpression = (expr) => modelNode(nodes, expr);

        for (const guardedExpr of [
            "settings.proxyCore",
            "settings.randomMixedPort",
            "settings.staticSystemProxyHost",
            "settings.mixinType",
            "settings.connMode",
            "settings.connProxyDisconnect",
            "profilePathDraft"
        ]) {
            const node = byExpression(guardedExpr);
            assert.equal(node.props["aria-disabled"], "true", `${guardedExpr} must be aria-disabled while busy`);
            assert.equal(node.props.inert, true, `${guardedExpr} must be inert while busy`);
        }

        const guardedPort = byExpression("settings.randomMixedPort");
        modelCallback(guardedPort)(true);
        assert.equal(mounted.vm.settings.randomMixedPort, false, "busy guard must block network model writes");

        const unguardedFont = byExpression("settings.editorFontSize");
        assert.equal(unguardedFont.props["aria-disabled"], undefined);
        modelCallback(unguardedFont)(18);
        assert.equal(mounted.vm.settings.editorFontSize, 18, "UI-only settings must stay editable while busy");
    } finally {
        mounted.destroy();
    }
});

test("Connections Settings controls share disabled semantics and reject stale callbacks while Home is busy", () => {
    const mounted = mountSettingsView({ proxyBusy: true });
    try {
        const nodes = collectNodes(mounted.root);
        for (const key of ["connMode", "connProxyDisconnect"]) {
            const node = modelNode(nodes, `settings.${key}`);
            assert.equal(node.props.disabled, true);
            assert.equal(node.props["aria-disabled"], "true");
            assert.equal(node.props.inert, true);
            modelCallback(node)(false);
            assert.equal(mounted.vm.settings[key], true);
        }
        mounted.parent.proxyBusy = false;
        for (const key of ["connMode", "connProxyDisconnect"]) {
            // The child may retain its old callback across the operation's end.
            modelCallback(modelNode(nodes, `settings.${key}`))(false);
            assert.equal(mounted.vm.settings[key], false);
        }
    } finally {
        mounted.destroy();
    }
});

test("a rejected language save preserves disk, visible preferences and tray language before a successful retry and reload", async (t) => {
    const home = fs.mkdtempSync(path.join(require("node:os").tmpdir(), "cfw-settings-language-"));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const repository = createSettingsRepository({ fs, path, yaml });
    await repository.saveAsync(home, createDefaultSettings({ language: 1 }));
    let rejectWrite = true;
    const durable = createSettingsRepository({
        path,
        yaml,
        fs: {
            ...fs,
            promises: {
                ...fs.promises,
                async rename(from, to) {
                    if (rejectWrite) throw Error("synthetic denied write");
                    return fs.promises.rename(from, to);
                }
            }
        }
    });
    const mounted = mountSettingsView({
        locale: 1,
        settings: await repository.loadAsync(home),
        saveSettings: (value) => durable.saveAsync(home, value)
    });
    try {
        const languageSelect = () => modelNode(collectNodes(mounted.root), "settings.language");
        await modelCallback(languageSelect())(0);
        assert.equal(mounted.vm.settings.language, 1);
        assert.equal((await repository.loadAsync(home)).language, 1);
        assert.deepEqual(mounted.languageChanges, []);
        assert.deepEqual(mounted.persistenceFailures, ["CFW_SETTINGS_PERSIST_FAILED"]);
        rejectWrite = false;
        await modelCallback(languageSelect())(0);
        await Vue.nextTick();
        assert.equal(mounted.vm.settings.language, 0);
        assert.deepEqual(mounted.languageChanges, [0]);
        const reloaded = await repository.loadAsync(home);
        assert.equal(reloaded.language, 0);
        assert.equal(reloaded.proxyCore, "mihomo");
        const fresh = mountSettingsView({ locale: 0, settings: reloaded });
        try {
            assert.equal(modelNode(collectNodes(fresh.root), "settings.language").props.index, 0);
        } finally {
            fresh.destroy();
        }
    } finally {
        mounted.destroy();
    }
});

test("a rapid language choice returning to the confirmed value is retained behind a delayed older save", async () => {
    let finish;
    const delayed = new Promise((resolve) => {
        finish = resolve;
    });
    const writes = [];
    const mounted = mountSettingsView({
        locale: 1,
        saveSettings: async (settings) => {
            writes.push(settings.language);
            if (writes.length === 1) await delayed;
        }
    });
    try {
        const selection = modelNode(collectNodes(mounted.root), "settings.language");
        const chinese = modelCallback(selection)(0);
        const english = modelCallback(selection)(1);
        await new Promise(setImmediate);
        assert.equal(mounted.vm.settings.language, 1);
        assert.deepEqual(mounted.languageChanges, []);
        assert.deepEqual(writes, [0]);
        finish();
        await Promise.all([chinese, english]);
        assert.equal(mounted.vm.settings.language, 1);
        assert.deepEqual(mounted.languageChanges, [0, 1]);
        assert.deepEqual(writes, [0, 1]);
    } finally {
        finish();
        mounted.destroy();
    }
});
