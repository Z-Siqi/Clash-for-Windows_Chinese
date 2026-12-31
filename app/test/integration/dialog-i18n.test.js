"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mountView } = require("../fixtures/mount-view");
const Vue = require("vue");
const Vuex = require("vuex");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const { createAlert } = require("../../main/src/renderer/features/renderer-ui/components/alert");
const { createInput } = require("../../main/src/renderer/features/renderer-ui/components/input");
const { createSelect } = require("../../main/src/renderer/features/renderer-ui/components/select");
const { createDns } = require("../../main/src/renderer/features/renderer-ui/components/dns");
const { createProfileEditor } = require("../../main/src/renderer/features/profiles/profile-editor-page");
const { createRouterPage } = require("../../main/src/renderer/features/router/page");
const { rendererComponents } = require("../fixtures/renderer-components");

const Empty = {
    render() {
        return Vue.h("span", this.$slots.default?.());
    }
};
const placeholders = (wrapper) => wrapper.findAll("[placeholder]").map((field) => field.attributes("placeholder"));
const hints = (wrapper) => wrapper.findAllComponents({ name: "HintView" }).map((hint) => hint.props("hint"));
function fixture() {
    const selection = Vue.reactive({ language: 0 });
    const labels = createTranslator(() => selection.language);
    const store = Vuex.createStore({ state: { app: {} }, getters: { theme: () => "dark" } });
    const common = { Vuex, getLanguage: () => labels, escCaptureComponent: Empty, selectViewComponent: Empty };
    return {
        selection,
        labels,
        store,
        common,
        instantiate: (component, props) =>
            mountView(component, { store, props, globals: { settings: {}, $removeEmoji: (value) => value } })
    };
}

test("shared dialogs localize implicit titles, required validation, cancellation and DNS record headings", async () => {
    const { selection, labels, common, instantiate } = fixture();
    const alertView = instantiate(createAlert(common)),
        alert = alertView.vm,
        input = instantiate(createInput(common)).vm;
    const select = instantiate(createSelect(common)).vm,
        dnsView = instantiate(createDns(common)),
        dns = dnsView.vm;
    const alertResult = alert.show({ content: "diagnostic" });
    dns.isShow = true;
    dns.status = "NOERROR";
    dns.answers = [{ name: "example.test", type: 1, TTL: 60, data: "127.0.0.1" }];
    dns.additionals = [{ name: "example.test", type: 28, TTL: 60, data: "::1" }];
    input.data = [{ required: true, value: "", name: "draft", key: "draft" }];
    for (const language of [0, 1, 0]) {
        selection.language = language;
        await Vue.nextTick();
        assert.ok(alertView.text().includes(labels.error()));
        input.handleDone();
        assert.equal(input.error, labels.requiredFieldMissing());
        const result = select.show({ items: [labels.ok(), labels.cancel()] });
        assert.equal(select.title, labels.select());
        assert.equal(select.isLastDifferent, true);
        select.handleItemSelect(0);
        await result;
        const rendered = dnsView.text();
        assert.ok(rendered.includes(labels.dnsAnswer()));
        assert.ok(rendered.includes(labels.dnsAdditional()));
        assert.ok(rendered.includes("127.0.0.1"));
    }
    alert.handleDone();
    await alertResult;
    const custom = alert.show({ title: "custom", content: "draft" });
    await Vue.nextTick();
    assert.ok(alertView.text().includes("custom"));
    alert.handleDone();
    await custom;
});

test("proxy and DHCP editor dialogs translate complete forms while retaining protocol values and unsaved fields", async () => {
    const { selection, labels, common, instantiate } = fixture();
    const profile = createProfileEditor({
        defineComponent,
        Vuex,
        getLanguage: common.getLanguage,
        profileFiles: {
            readProfile: async () => {
                throw Error("Unexpected editor read");
            }
        }
    });
    const proxyView = instantiate(profile.components.AppendProxyView, { type: 0 }),
        proxy = proxyView.vm;
    const routerView = instantiate(
            createRouterPage({
                defineComponent,
                Vuex,
                getLanguage: common.getLanguage,
                getNetworkInterfaces: async () => []
            }).components.ConfigView
        ),
        router = routerView.vm;
    proxy.proxyName = "draft";
    router.rangeFrom = "192.168.1.100";
    for (const language of [0, 1, 0]) {
        selection.language = language;
        await Vue.nextTick();
        await proxyView.setProps({ type: 0 });
        proxy.groupType = "url-test";
        await Vue.nextTick();
        assert.ok(proxyView.text().includes(labels.newProxyGroupTitle()));
        assert.ok(proxyView.get(".form-header").text().includes(labels.profileRequiredHint()));
        assert.ok(placeholders(proxyView).includes(labels.proxyGroupName()));
        assert.ok(placeholders(proxyView).includes(labels.intervalSeconds()));
        await proxyView.setProps({ type: 1 });
        proxy.proxyType = "anytls";
        await Vue.nextTick();
        assert.ok(proxyView.text().includes(labels.newProxyTitle()));
        assert.ok(proxyView.get('label:has([name="name"])').text().includes(labels.profileNodeName()));
        for (const key of [
            "password",
            "clientFingerprintPlaceholder",
            "alpnPlaceholder",
            "idleSessionCheckInterval",
            "idleSessionTimeout",
            "minimumIdleSessions"
        ]) {
            assert.ok(placeholders(proxyView).includes(labels[key]()));
        }
        await proxyView.setProps({ data: { name: "existing" } });
        assert.ok(proxyView.text().includes(labels.editProxyTitle()));
        await proxyView.setProps({ type: 0 });
        assert.ok(proxyView.text().includes(labels.editProxyGroupTitle()));
        await proxyView.setProps({ data: null });
        const rendered = routerView.text();
        for (const key of [
            "interfaceName",
            "dhcpIPRange",
            "rangeFrom",
            "rangeTo",
            "subnetMask",
            "defaultGateway",
            "primaryDNS",
            "alternativeDNS",
            "continueAction"
        ]) {
            assert.ok(rendered.includes(labels[key]()), key);
        }
        assert.equal(proxy.proxyName, "draft");
        assert.equal(router.rangeFrom, "192.168.1.100");
        assert.ok(proxy.proxyTypes.includes("anytls"));
        assert.ok(proxy.proxyTypes.includes("vless"));
    }
});

test("script and Diff editors translate their hints and script result without altering the returned value", async () => {
    const { instantiate } = fixture();
    for (const locale of [0, 1]) {
        const labels = createTranslator(locale),
            dialogs = [];
        const components = rendererComponents({
            locale,
            overrides: { utilities: { showMessageBox: (options) => dialogs.push(options) } }
        });
        const scriptView = instantiate(components["script-editor"]),
            diffView = instantiate(components["diff-editor"]);
        const script = scriptView.vm,
            diff = diffView.vm;
        script.isShow = true;
        script.isLoading = true;
        diff.isShow = true;
        await Vue.nextTick();
        assert.ok(hints(scriptView).includes(labels.pleaseWait()));
        assert.ok(hints(diffView).includes(labels.sideBySideMode()));
        script.editorCode = { getValue: () => "script", dispose() {} };
        const session = script.beginDialog().catch(() => {});
        script.clashApi = { runScript: async () => ({ data: { result: "DIRECT" } }) };
        script.isLoading = false;
        await script.test();
        assert.equal(dialogs.at(-1).message, labels.scriptTestResult({ result: "DIRECT" }));
        script.cancel();
        await session;
    }
});
