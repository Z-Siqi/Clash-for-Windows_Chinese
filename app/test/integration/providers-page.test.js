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
                    local: { name: "local", vehicleType: "Inline", proxies: [{ name: "inside" }] },
                    compatible: { name: "compatible", vehicleType: "Compatible", proxies: [] }
                }
            }
        }),
        getRuleProviders: async () => ({
            status: 200,
            data: {
                providers: {
                    rules: { name: "rules", vehicleType: "File", ruleCount: 2 },
                    inline: { name: "inline", vehicleType: "Inline", ruleCount: 4 }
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
                currentProfilePayload: { "rule-providers": { rules: { format: "mrs" } } },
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
        ["remote", "local"]
    );
    assert.deepEqual(
        vm.ruleProviders.map((value) => value.name),
        ["rules", "inline"]
    );
    const rows = vmView.findAll(".provider-item");
    assert.match(rows[0].text(), /providerNodesMissing/);
    assert.equal(rows[1].findAll(".icon-btn").length, 0);
    assert.match(rows[2].text(), /MRS/);
    assert.match(rows[2].text(), /folder_open/);
    assert.doesNotMatch(rows[2].text(), /code/);
    assert.match(rows[3].text(), /inlineProviderHint/);
    assert.equal(rows[3].findAll(".icon-btn").length, 0);
    assert.equal(vmView.classes().join(" "), "main-provider-view");
    assert.equal(vm.$options.__scopeId, "data-v-3e34584d");
    vm.providers[1].testUrl = "http://127.0.0.1/health";
    await Vue.nextTick();
    assert.match(rows[1].text(), /network_check/);
    assert.doesNotMatch(rows[1].text(), /code|refresh/);
});

test("a proxy and a text rule sharing an MRS path expose only folder actions for the file", async () => {
    const calls = [];
    const api = {
        getProxyProviders: async () => ({
            status: 200,
            data: { providers: { proxy: { name: "proxy", vehicleType: "File" } } }
        }),
        getRuleProviders: async () => ({
            status: 200,
            data: { providers: { alias: { name: "alias", vehicleType: "File" } } }
        })
    };
    const store = Vuex.createStore({
        state: {
            app: {
                clashPath: "C:\\profile",
                currentProfilePayload: {
                    "proxy-providers": { proxy: { path: "cache/file.yaml" } },
                    "rule-providers": {
                        source: { "<<": { path: "CACHE/file.yaml", format: "mrs" } },
                        alias: { path: "C:\\profile\\cache\\.\\file.yaml", format: "text" }
                    }
                }
            }
        }
    });
    const page = createPage({
        path: path.win32,
        providerFiles: {
            open: async (...args) => calls.push(["open", ...args]),
            reveal: async (...args) => calls.push(["reveal", ...args])
        }
    });
    const component = {
        mixins: [
            { computed: { clashApi: () => api, clashPath: () => store.state.app.clashPath, settings: () => ({}) } },
            page
        ]
    };
    const view = mountView(component, { store });
    await view.vm.fetchData();
    const rows = view.findAll(".provider-item");
    assert.equal(rows.length, 2);
    for (const row of rows) {
        assert.doesNotMatch(row.text(), /code/);
        const folder = row.findAll(".icon-btn").find((item) => item.text().includes("folder_open"));
        await folder.trigger("click");
    }
    await view.vm.handleEditProviderFile("proxy", view.vm.providers[0]);
    await view.vm.handleEditProviderFile("rule", view.vm.ruleProviders[0]);
    assert.deepEqual(calls, [
        ["reveal", "proxy", "proxy"],
        ["reveal", "rule", "alias"]
    ]);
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
            write: async (kind, name, source, original, current) =>
                calls.push(["write", kind, name, source, original, current()]),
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
        ["write", "proxy", "one", "changed", "original", true]
    ]);
    context.settings.editProfileWithCFWEditor = false;
    await page.methods.handleEditProviderFile.call(context, "rule", { name: "two" });
    assert.deepEqual(calls.at(-1), ["open", "rule", "two"]);
});

test("text rule sets use plain text even if the shared provider cache has a YAML suffix", async () => {
    const writes = [];
    const page = createPage({
        providerFiles: { read: async () => "example.test\n", write: async (...args) => writes.push(args) }
    });
    const languages = [];
    const context = {
        currentProfilePayload: { "rule-providers": { plain: { "<<": { format: "text" } } } },
        settings: { editProfileWithCFWEditor: true },
        $code: async (options) => {
            languages.push(options.language);
            return { code: "*.lan\n" };
        }
    };
    await page.methods.handleEditProviderFile.call(context, "rule", { name: "plain", vehicleType: "File" });
    await page.methods.handleEditProviderFile.call(context, "rule", { name: "yaml", vehicleType: "File" });
    assert.deepEqual(languages, ["plaintext", undefined]);
    assert.deepEqual(writes[0].slice(0, 4), ["rule", "plain", "*.lan\n", "example.test\n"]);
});

test("a failed provider save offers one read-only draft, without exposing server messages or retrying", async () => {
    const edits = [],
        prompts = [],
        writes = [];
    const page = createPage({
        providerFiles: {
            read: async () => "old",
            write: async (...args) => {
                writes.push(args);
                throw Error("private error");
            }
        }
    });
    const context = {
        currentProfilePayload: { "rule-providers": { one: { format: "text" } } },
        settings: { proxyCore: "mihomo", editProfileWithCFWEditor: true },
        $code: async (options) => {
            edits.push(options);
            return { code: "draft" };
        },
        $select: async (options) => {
            prompts.push(options);
            return [0];
        }
    };
    await page.methods.handleEditProviderFile.call(context, "rule", { name: "one", vehicleType: "HTTP" });
    assert.equal(writes.length, 1);
    assert.equal(edits.length, 2);
    assert.equal(edits[1].readOnly, true);
    assert.equal(edits[1].code, "draft");
    assert.equal(edits[1].language, "plaintext");
    assert.equal(prompts[0].message, "providerSaveUnconfirmed");
    assert.doesNotMatch(JSON.stringify(prompts), /private error|"draft"/);
});

test("switching cores while editing a provider retires the original save", async () => {
    const writes = [];
    const page = createPage({
        providerFiles: { read: async () => "old", write: async (...args) => writes.push(args) }
    });
    const context = {
        currentProfilePayload: {},
        settings: { proxyCore: "mihomo", editProfileWithCFWEditor: true },
        $code: async () => {
            context.settings.proxyCore = "clash";
            return { code: "changed" };
        }
    };
    await page.methods.handleEditProviderFile.call(context, "rule", { name: "one", vehicleType: "HTTP" });
    assert.deepEqual(writes, []);
});

test("Providers page: production entry delegates to the named factory", () => {
    assertRendererComposition("createProvidersPage", [
        "handleAllProvidersUpdate: function",
        "handleRuleProviderUpdate: function"
    ]);
});

test("MRS definitions and retired edits cannot open or overwrite a rule file", async () => {
    const calls = [];
    const page = createPage({
        providerFiles: {
            read: async () => calls.push("read"),
            write: async () => calls.push("write"),
            open: async () => calls.push("open")
        }
    });
    const context = {
        settings: { editProfileWithCFWEditor: true },
        currentProfilePayload: { "rule-providers": { one: { "<<": { format: "mrs" } } } },
        $code: async () => {
            context.currentProfilePayload = { "rule-providers": { one: { format: "mrs" } } };
            return { code: "changed" };
        }
    };
    const edit = () => page.methods.handleEditProviderFile.call(context, "rule", { name: "one", vehicleType: "HTTP" });
    await edit();
    context.settings.editProfileWithCFWEditor = false;
    await edit();
    assert.deepEqual(calls, []);
    context.settings.editProfileWithCFWEditor = true;
    context.currentProfilePayload = { "rule-providers": { one: { format: "yaml" } } };
    await edit();
    assert.deepEqual(calls, ["read"]);
});
