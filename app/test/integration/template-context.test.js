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

function pageOptions(labels) {
    const { createRendererPages } = require("../../main/src/renderer/entry/create-pages");
    const runtime = {
        getLanguage: () => labels,
        electron: { shell: {}, ipcRenderer: {} },
        cache: { get() {} },
        keys: {},
        platform: { isWindows: () => false, isMacOS: () => true, isLinux: () => false },
        processObject: { platform: "darwin" },
        lodash: require("../../main/node_modules/lodash"),
        path,
        serviceModule: { status: {} },
        utilities: {},
        profileNetworkEffects: {},
        yaml: {},
        store: { state: { app: {} } },
        scripts: {},
        firewall: {},
        axios: {},
        moment: () => new Date(),
        profilesRepository: {},
        coreLifecycle: {},
        profileParser: {},
        providerFiles: {},
        scheduler: {},
        publicContent: {}
    };
    return createRendererPages({
        Vuex,
        modifyState: { language: 0 },
        runtime,
        components: { SwitchView: "input", InfoIcon: "span" },
        version: "fixture"
    });
}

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
