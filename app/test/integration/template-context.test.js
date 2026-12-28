"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const path = require("node:path");
const { Vue } = require("../fixtures/vue-dom");
const Vuex = require("vuex");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { createGlobalMixin } = require("../../main/src/renderer/entry/global-mixin");
const { VueTemplateCompiler } = require("../../../scripts/build/vue-templates");
const { sourceFiles } = require("../../../scripts/check-quality");

const { pageOptions } = require("../fixtures/renderer-pages");
const keys = (option) => (Array.isArray(option) ? option : Object.keys(option || {}));
function componentFields(component, globalMixin) {
    const fields = new Set(["$emit", "$router", "$route", "$slots"]);
    for (const options of [globalMixin, ...(component.mixins || []), component]) {
        for (const group of [
            options.props,
            options.inject,
            options.methods,
            options.computed,
            options.data?.call({ $store: { state: { app: {} } } })
        ]) {
            for (const key of keys(group)) fields.add(key);
        }
    }
    return fields;
}

function missingFields(required, fields, settingsFields, labels) {
    return required.filter((access) => {
        const [root, property] = access.split(".");
        if (!property) return !fields.has(root);
        if (root === "viewModel" && settingsFields) return !settingsFields.has(property);
        if (root === "labels") return !(property in labels);
        return false;
    });
}

test("unknown template fields are caught even inside hidden branches", () => {
    assert.deepEqual(
        missingFields(["known", "typo", "viewModel.missing", "labels.absent"], new Set(["known"]), new Set(), {}),
        ["typo", "viewModel.missing", "labels.absent"]
    );
});

test("every compiled template can resolve its fields in the assembled page or settings context", (t) => {
    const compiler = new VueTemplateCompiler();
    const labels = createTranslator(() => 0);
    const mixin = createGlobalMixin({ Vuex });
    const pending = new Map(),
        byRender = new Map();
    const failures = [];
    const check = (file, fields, settingsFields) => {
        const missing = missingFields(pending.get(file), fields, settingsFields, labels);
        if (missing.length) failures.push(file + ": " + missing.join(", "));
        pending.delete(file);
    };
    let settingsFields;
    for (const file of sourceFiles("app/main/src/renderer").filter((file) => file.endsWith(".template.html"))) {
        const absolute = path.resolve(__dirname, "../../..", file);
        pending.set(file, compiler.compileFile(absolute).contextFields);
        const template = require(absolute);
        const render = template.render;
        if (file.includes("/settings/sections/") || file.endsWith("/settings/page.template.html")) {
            // Settings render helpers supply plain objects. Capture those actual
            // objects before the page factories import the compiled functions.
            template.render = (context) => {
                check(file, new Set(Object.keys(context)), settingsFields);
                return Vue.h("div");
            };
            t.after(() => {
                template.render = render;
            });
        } else byRender.set(render, file);
    }
    const pages = pageOptions(labels);
    const visited = new Set();
    function inspect(component) {
        if (!component || visited.has(component)) return;
        visited.add(component);
        const file = byRender.get(component.render);
        if (file) check(file, componentFields(component, mixin));
        Object.values(component.components || {}).forEach(inspect);
    }
    Object.values(pages).forEach(inspect);
    settingsFields = componentFields(pages.setting, mixin);
    // Both system proxy and experimental sections are visible on macOS.
    pages.setting.render.call({ settings: {}, isMacOS: true, isWindows: false });
    assert.deepEqual([...pending.keys()], [], "Every template must have an exercised owner");
    assert.deepEqual(failures, []);
});

test("dashboard routes reach distinct production pages and keep the intended views cached", async () => {
    const Router = require("vue-router");
    const { createRendererRouter } = require("../../main/src/renderer/features/renderer-ui/router");
    const pages = pageOptions(createTranslator(1));
    const router = createRendererRouter({ Router, pages, history: Router.createMemoryHistory() });
    const paths = ["about", "connection", "general", "log", "provider", "proxy", "router", "server", "setting"];
    const routes = router.getRoutes().filter((entry) => entry.path.startsWith("/home/"));
    const verify = (entries) => {
        assert.deepEqual(
            entries.map((entry) => entry.path).sort(),
            paths.map((path) => "/home/" + path)
        );
        const views = new Set();
        for (const entry of entries) {
            const page = entry.components.default;
            assert.ok(page && page === pages[entry.path.slice("/home/".length)], entry.path);
            assert.equal(typeof page.render, "function");
            assert.equal(!!entry.meta.keepAlive, entry.path !== "/home/log");
            assert.ok(!views.has(page), entry.path);
            views.add(page);
        }
    };
    verify(routes);
    assert.throws(() => verify(routes.slice(1)), assert.AssertionError);
    assert.throws(() => verify([routes[1], ...routes.slice(1)]), assert.AssertionError);
    const wrong = { ...routes[0], components: routes[1].components };
    assert.throws(() => verify([wrong, ...routes.slice(1)]), assert.AssertionError);
    await router.push("/missing");
    assert.equal(router.currentRoute.value.path, "/home/general");
    assert.equal(router.currentRoute.value.matched[0].components.default, pages.home);
});

test("Home and General keep legacy clients gated during reconnects without replacing the API", () => {
    const { createAppGetters } = require("../../main/src/renderer/features/application-state/getters");
    const { createAppMutations } = require("../../main/src/renderer/features/application-state/mutations");
    const controllerApi = Object.freeze({ getConfig: () => assert.fail("reading a client cannot submit a request") });
    const store = Vuex.createStore({
        modules: {
            app: {
                state: { confData: {} },
                getters: createAppGetters({ controllerApi }),
                mutations: createAppMutations({})
            }
        }
    });
    const pages = pageOptions(createTranslator(1));
    const view = { $store: store };
    for (const [address, available] of [
        [undefined, false],
        ["127.0.0.1:0", false],
        ["127.0.0.1:9090", true],
        ["127.0.0.1:9091", true],
        ["invalid", false],
        ["127.0.0.1:9090", true],
        [undefined, false]
    ]) {
        store.commit("SET_CONF_DATA", { data: address ? { "external-controller": address } : {} });
        const expected = available ? controllerApi : null;
        assert.equal(pages.home.computed.clashAxiosClient.call(view), expected);
        assert.equal(pages.home.computed.clashGotClient.call(view), expected);
        assert.equal(pages.general.computed.clashAxiosClient.call(view), expected);
        assert.equal(store.getters.clashApi, controllerApi);
    }
});
