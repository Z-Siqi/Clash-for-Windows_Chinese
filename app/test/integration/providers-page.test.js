"use strict";

const { mountView } = require("../fixtures/mount-view");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Vue = require("vue");
const Vuex = require("vuex");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const { createProvidersPage } = require("../../main/src/renderer/features/providers/page");
const { assertRendererComposition } = require("../fixtures/assert-renderer-composition");

const EmptyComponent = {
    render() {
        return require("vue").h("span", this.$slots.default?.());
    }
};
const labels = new Proxy({}, { get: (_target, key) => () => String(key) });

function createPage(overrides = {}) {
    return createProvidersPage({
        defineComponent,
        Vuex,
        getLanguage: () => labels,
        moment: () => ({
            locale() {
                return this;
            },
            fromNow: () => "now"
        }),
        connectedStatus: "connected",
        electron: { shell: { openPath() {} } },
        fs: { readFileSync: () => Buffer.from(""), writeFileSync() {} },
        path,
        Hint: EmptyComponent,
        ...overrides
    });
}

test("Providers page: extracted component renders and loads only supported providers", async () => {
    const api = {
        getProxyProviders: async () => ({
            status: 200,
            data: {
                providers: {
                    remote: { name: "remote", vehicleType: "HTTP", proxies: [] },
                    compatible: { name: "compatible", vehicleType: "Compatible", proxies: [] }
                }
            }
        }),
        getRuleProviders: async () => ({
            status: 200,
            data: {
                providers: {
                    rules: { name: "rules", vehicleType: "File", ruleCount: 2 }
                }
            }
        })
    };
    const store = Vuex.createStore({
        state: {
            app: {
                clashPath: "profile",
                clashStatus: "connected",
                profileRefreshTimes: 0,
                currentProfilePayload: {},
                settings: {}
            }
        },
        getters: { clashAxiosClient: () => ({}) }
    });
    const Component = { mixins: [{ computed: { clashApi: () => api } }, createPage()] };
    const vmView = mountView(Component, { store });
    const vm = vmView.vm;
    await vm.fetchData();
    assert.deepEqual(
        vm.providers.map((value) => value.name),
        ["remote"]
    );
    assert.deepEqual(
        vm.ruleProviders.map((value) => value.name),
        ["rules"]
    );
    assert.equal(vmView.classes().join(" "), "main-provider-view");
    assert.equal(vm.$options.__scopeId, "data-v-3e34584d");
});

test("Providers page: update failure and cancellation preserve provider state contracts", async () => {
    const page = createPage();
    const context = {
        providers: [{ name: "one", vehicleType: "HTTP", isUpdating: false, message: "" }],
        ruleProviders: [],
        updateAbortCtl: new AbortController(),
        healthCheckAbortCtl: new AbortController(),
        clashApi: { updateProxyProvider: async () => ({ status: 500, data: {} }) },
        fetchSingleData: page.methods.fetchSingleData
    };
    await page.methods.handleProviderUpdate.call(context, 0);
    assert.equal(context.providers[0].isUpdating, false);
    assert.equal(context.providers[0].message, "couldNotUpdateProvider");

    let aborted = 0;
    context.updateAbortCtl = { abort: () => aborted++ };
    Object.defineProperty(context, "updatingProvidersCount", { value: 1 });
    page.methods.handleAllProvidersUpdate.call(context);
    assert.equal(aborted, 1);
});

test("Providers page edits by semantic identity without supplying a filesystem path", async () => {
    const calls = [];
    const page = createPage({
        providerFiles: {
            read: async (...args) => {
                calls.push(["read", ...args]);
                return "original";
            },
            write: async (...args) => calls.push(["write", ...args]),
            open: async (...args) => calls.push(["open", ...args])
        }
    });
    const context = {
        settings: { editProfileWithCFWEditor: true, editorFontSize: 12 },
        $code: async (input) => {
            assert.equal(input.code, "original");
            return { code: "changed" };
        }
    };
    await page.methods.handleEditProviderFile.call(context, "proxy", { name: "one" });
    assert.deepEqual(calls, [
        ["read", "proxy", "one"],
        ["write", "proxy", "one", "changed"]
    ]);
    context.settings.editProfileWithCFWEditor = false;
    await page.methods.handleEditProviderFile.call(context, "rule", { name: "two" });
    assert.deepEqual(calls.at(-1), ["open", "rule", "two"]);
});

test("Providers page: production entry delegates to the named factory", () => {
    assertRendererComposition("createProvidersPage", [
        "handleAllProvidersUpdate: function",
        "handleRuleProviderUpdate: function"
    ]);
});
