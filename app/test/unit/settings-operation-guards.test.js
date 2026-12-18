"use strict";

const { homeWorkflow } = require("../fixtures/home-workflow");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
    guardProxyControl,
    guardSettingsMethods,
    isProxySetting
} = require("../../main/src/renderer/features/settings/proxy-operation-guards");
const { createSettingsProxy } = require("../../main/src/renderer/features/settings/settings-proxy");
const { createGlobalMixin } = require("../../main/src/renderer/entry/global-mixin");
const Vuex = require("vuex");

test("proxy controls apply disabled props and consult the live guard when emitting", () => {
    const changes = [];
    const vm = { proxyBusy: false };
    const core = guardProxyControl(vm, { onSelect: (value) => changes.push(value) });
    const action = guardProxyControl(vm, { onClick: () => changes.push("clicked") });
    vm.proxyBusy = true;
    core.onSelect("clash");
    action.onClick();
    assert.deepEqual(changes, []);
    const disabled = guardProxyControl(vm, { onSelect() {} });
    assert.equal(disabled["aria-disabled"], "true");
    assert.equal(disabled.inert, true);
    vm.proxyBusy = false;
    core.onSelect("clash");
    action.onClick();
    assert.deepEqual(changes, ["clash", "clicked"]);
});

test("settings actions and an existing settings proxy respect the live operation guard", () => {
    let busy = false,
        saved = { proxyCore: "mihomo", editorFontSize: 13 },
        executions = 0;
    const proxy = createSettingsProxy({
        getSettings: () => saved,
        saveSettings: (value) => {
            saved = value;
        },
        cloneDeep: structuredClone,
        canWrite: (key) => !busy || !isProxySetting(key)
    });
    const methods = guardSettingsMethods({
        handleProxyCoreChange() {
            executions++;
        }
    });
    const vm = { ...homeWorkflow({ proxyBusy: true }) };
    assert.equal(methods.handleProxyCoreChange.call(vm, 0), false);
    busy = true;
    proxy.proxyCore = "clash";
    proxy.editorFontSize = 15;
    assert.equal(saved.proxyCore, "mihomo");
    assert.equal(saved.editorFontSize, 15);
    assert.equal(executions, 0);
    busy = false;
    proxy.proxyCore = "clash";
    assert.equal(saved.proxyCore, "clash");
});

test("only the TAP operation owner can persist its mode while the shared operation guard is held", () => {
    const mixin = createGlobalMixin({ Vuex, cloneDeep: structuredClone });
    for (const [name, operation, allowed] of [
        ["landing-page", "tap", true],
        ["landing-page", "tun", false],
        ["settings-page", "tap", false]
    ]) {
        let saved = { legacyTapMode: "enabled", proxyCore: "mihomo" };
        const context = {
            $options: { name },
            $store: { state: { app: { proxyOperationState: { busy: true, operation } } } },
            get sts() {
                return saved;
            },
            patchSettings({ obj }) {
                saved = { ...saved, ...obj };
                return Promise.resolve();
            }
        };
        const settings = mixin.computed.settings.call(context);
        settings.legacyTapMode = "mixin";
        settings.proxyCore = "clash";
        assert.equal(saved.legacyTapMode, allowed ? "mixin" : "enabled");
        assert.equal(saved.proxyCore, "mihomo");
    }
});

test("only the TAP multicast operation owner may change compatibility while busy", () => {
    const mixin = createGlobalMixin({ Vuex, cloneDeep: structuredClone });
    for (const [name, operation, allowed] of [
        ["landing-page", "tapMulticast", true],
        ["landing-page", "tap", false],
        ["settings-page", "tapMulticast", false]
    ]) {
        let saved = { tapAllowMulticast: false, legacyTapMode: "mixin" };
        const context = {
            $options: { name },
            $store: { state: { app: { proxyOperationState: { busy: true, operation } } } },
            get sts() {
                return saved;
            },
            patchSettings({ obj }) {
                saved = { ...saved, ...obj };
                return Promise.resolve();
            }
        };
        const settings = mixin.computed.settings.call(context);
        settings.tapAllowMulticast = true;
        settings.legacyTapMode = "enabled";
        assert.equal(saved.tapAllowMulticast, allowed);
        assert.equal(saved.legacyTapMode, name === "landing-page" && operation === "tap" ? "enabled" : "mixin");
    }
});
