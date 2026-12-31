"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createGlobalMixin } = require("../../main/src/renderer/entry/global-mixin");
const { mountComponent, Vue } = require("../fixtures/vue-dom");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const { createSettingsPageComponents } = require("../../main/src/renderer/features/settings/page-components");
const path = require("node:path");

const root = path.resolve(__dirname, "../../..");
const { mergeSettings } = require(path.join(root, "app/main/src/shared/features/settings/settings-defaults"));
const { SettingsFile } = require(path.join(root, "app/main/src/shared/features/settings/load-settings"));

const defaults = mergeSettings({});
assert.deepEqual(defaults, {
    shortcutSystemProxy: "",
    shortcutTun: "",
    shortcutMixin: "",
    shortcutGlobalMode: "",
    shortcutRuleMode: "",
    shortcutDirectMode: "",
    shortcutScriptMode: "",
    shortcutRunTrayScript: "",
    shortcutShowHideDashboard: "",
    showNewVersionIcon: true,
    hideAfterStartup: false,
    randomControllerPort: true,
    runTimeFormat: "hh : mm : ss",
    trayOrders: [["icon"], ["status", "traffic", "text"]],
    hideTrayIcon: false,
    connShowProcess: true,
    connProxyDisconnect: true,
    logRetentionDays: 7,
    legacyTapMode: "mixin",
    tapAllowMulticast: false,
    allowRemoteGroupIcons: true,
    showTrayProxyDelayIndicator: true,
    checkForUpdates: true,
    actionScriptsEnabled: true,
    disableLoadingAdsLink: true,
    allowRemoteProfileParsers: false,
    allowHttpExternalLinks: false,
    proxyCore: "mihomo"
});

const customTrayOrders = [["text"]];
const custom = mergeSettings({
    showNewVersionIcon: false,
    hideAfterStartup: true,
    randomControllerPort: false,
    runTimeFormat: "HH:mm:ss",
    trayOrders: customTrayOrders,
    hideTrayIcon: true,
    connShowProcess: false,
    connProxyDisconnect: false,
    showTrayProxyDelayIndicator: false,
    checkForUpdates: false,
    disableLoadingAdsLink: false,
    allowRemoteProfileParsers: true,
    allowHttpExternalLinks: true,
    preserved: "value"
});
assert.equal(custom.showNewVersionIcon, false);
assert.equal(custom.hideAfterStartup, true);
assert.equal(custom.randomControllerPort, false);
assert.equal(custom.runTimeFormat, "HH:mm:ss");
assert.equal(custom.trayOrders, customTrayOrders);
assert.equal(custom.preserved, "value");
assert.equal(custom.connProxyDisconnect, false);
assert.equal(mergeSettings({ legacyTapEnabled: false, proxyCore: "clash" }).legacyTapMode, "disabled");
assert.equal(mergeSettings({ proxyCore: "clash" }).legacyTapMode, "mixin");
assert.equal(mergeSettings({ tapAllowMulticast: true }).tapAllowMulticast, true);
assert.equal(mergeSettings({ tapAllowMulticast: "true" }).tapAllowMulticast, false);
assert.equal(custom.allowRemoteProfileParsers, true);
assert.equal(custom.allowHttpExternalLinks, true);
assert.equal(mergeSettings({ actionScriptsEnabled: false }).actionScriptsEnabled, false);
assert.equal(mergeSettings({ shortcutTun: "Control+F9" }).shortcutTun, "Control+F9");
assert.equal(mergeSettings({ allowHttpExternalLinks: "true" }).allowHttpExternalLinks, false);

test("both cores use a seven day log default and accept only positive whole days", () => {
    for (const proxyCore of ["mihomo", "clash"]) {
        for (const logRetentionDays of [
            undefined,
            null,
            "",
            false,
            0,
            -1,
            2.5,
            "2e3",
            "14d",
            Number.MAX_SAFE_INTEGER + 1
        ])
            assert.equal(mergeSettings({ proxyCore, logRetentionDays }).logRetentionDays, 7);
        for (const logRetentionDays of [1, "14", 30, 365])
            assert.equal(mergeSettings({ proxyCore, logRetentionDays }).logRetentionDays, Number(logRetentionDays));
    }
});

test("remote group icons default to on and respect a saved opt-out", () => {
    for (const proxyCore of ["mihomo", "clash"]) {
        assert.equal(mergeSettings({ proxyCore }).allowRemoteGroupIcons, true);
        assert.equal(mergeSettings({ proxyCore, allowRemoteGroupIcons: true }).allowRemoteGroupIcons, true);
        for (const allowRemoteGroupIcons of [false, null, "false", "true", 1])
            assert.equal(mergeSettings({ proxyCore, allowRemoteGroupIcons }).allowRemoteGroupIcons, false);
    }
});

const defaultsAgain = mergeSettings({});
defaults.trayOrders[0].push("mutated");
assert.deepEqual(defaultsAgain.trayOrders, [["icon"], ["status", "traffic", "text"]]);

test("settings files load asynchronously and recover defaults", async () => {
    let profileLanguage;
    const loaded = await new SettingsFile({
        fs: {
            promises: {
                readFile: async (file) => {
                    assert.equal(file, path.join("C:\\clash", "cfw-settings.yaml"));
                    return "language: 0";
                }
            }
        },
        path,
        yaml: { parse: () => ({ language: 0, hideTrayIcon: true }) }
    }).loadAsync("C:\\clash", (language) => {
        profileLanguage = language;
    });
    assert.equal(profileLanguage, 0);
    assert.equal(loaded.hideTrayIcon, true);
    assert.equal(loaded.randomControllerPort, true);

    const recovered = await new SettingsFile({
        fs: {
            promises: {
                readFile: async () => {
                    throw new Error("missing");
                }
            }
        },
        path,
        yaml: {
            parse: () => {
                throw new Error("should not parse");
            }
        }
    }).loadAsync("C:\\missing");
    assert.deepEqual(recovered, mergeSettings({}));
});

assert.equal(mergeSettings({ proxyCore: "mihomo" }).proxyCore, "mihomo");
assert.equal(mergeSettings({ proxyCore: "unknown" }).proxyCore, "mihomo");
assert.equal(mergeSettings({ proxyCore: "clash" }).proxyCore, "clash");
const { Section } = createSettingsPageComponents({ defineComponent, Vuex: require("vuex") });
const emptySection = mountComponent(Section, { props: { title: "empty" } });
assert.equal(emptySection.element.querySelector(".main-setting-section"), null);
emptySection.unmount();
const section = mountComponent({
    render: () => Vue.h(Section, { title: "General" }, { default: () => Vue.h("span", "setting") })
});
assert.equal(section.element.querySelector(".main-setting-section .content").textContent, "setting");
section.unmount();
console.log("settings defaults smoke: PASS");

test("global settings initialization awaits the injected asynchronous repository before publishing", async () => {
    let release;
    const gate = new Promise((resolve) => {
        release = resolve;
    });
    const events = [];
    const settings = { proxyCore: "clash", language: "0", hideTrayIcon: true };
    const mixin = createGlobalMixin({
        Vuex: require("vuex"),
        setLanguageIndex: (value) => events.push(["language", value]),
        settingsRepository: {
            load() {
                throw Error("synchronous load must not run");
            },
            async loadAsync(home, onLanguage) {
                assert.equal(home, "isolated-home");
                await gate;
                onLanguage(settings.language);
                return settings;
            }
        }
    });
    const context = { clashPath: "isolated-home", setSettingsObject: ({ obj }) => events.push(["publish", obj]) };
    const loading = mixin.methods.loadSettings.call(context);
    await Promise.resolve();
    assert.deepEqual(events, []);
    release();
    await loading;
    assert.deepEqual(events, [
        ["language", "0"],
        ["publish", settings]
    ]);
    const previous = events.slice();
    const failing = createGlobalMixin({
        Vuex: require("vuex"),
        setLanguageIndex() {
            throw Error("must not change language");
        },
        settingsRepository: {
            async loadAsync() {
                throw Error("synthetic unavailable repository");
            }
        }
    });
    await assert.rejects(failing.methods.loadSettings.call(context), /unavailable repository/);
    assert.deepEqual(events, previous);
});

test("global settings startup dispatches its serialized async action and fallback reads use async IO", async () => {
    const calls = [];
    const mixin = createGlobalMixin({
        Vuex: require("vuex"),
        setLanguageIndex() {},
        settingsRepository: new SettingsFile({
            fs: { promises: { readFile: async () => "proxyCore: clash" } },
            path,
            yaml: require("../../main/node_modules/yaml")
        })
    });
    const dispatched = await mixin.methods.loadSettings.call({
        $store: {
            dispatch: async (name, payload) => {
                calls.push([name, typeof payload.onLanguage]);
                return true;
            }
        }
    });
    assert.equal(dispatched, true);
    assert.deepEqual(calls, [["LOAD_SETTINGS", "function"]]);
    let saved;
    await mixin.methods.loadSettings.call({
        clashPath: "isolated-home",
        setSettingsObject: ({ obj }) => {
            saved = obj;
        }
    });
    assert.equal(saved.proxyCore, "clash");
    assert.equal(saved.randomControllerPort, true);
});
