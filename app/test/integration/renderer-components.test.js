"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mountView } = require("../fixtures/mount-view");
const Vue = require("vue");
const Vuex = require("vuex");
const { rendererComponents } = require("../fixtures/renderer-components");

function instantiate(component, propsData = {}) {
    const store = Vuex.createStore({ state: { app: { settings: {} } }, getters: { theme: () => "dark" } });
    return mountView(component, { store, props: propsData, globals: { settings: {}, $removeEmoji: (value) => value } });
}

test("Diff editor honors the explicit side-by-side toggle at narrow widths", async () => {
    let createdOptions;
    const updates = [];
    const editor = { addAction() {}, setModel() {}, dispose() {}, updateOptions: (value) => updates.push(value) };
    const monaco = {
        editor: {
            create() {},
            createModel: (code) => ({ getValue: () => code }),
            createDiffEditor(_element, options) {
                createdOptions = options;
                return editor;
            }
        },
        languages: { registerCompletionItemProvider() {} },
        KeyMod: { CtrlCmd: 1 },
        KeyCode: { KeyS: 2 }
    };
    const components = rendererComponents({ monaco });
    const component = Object.values(components).find((value) => value.name === "DiffView");
    const vm = instantiate(component).vm;
    const pending = vm.show({ base: "mode: rule", change: "mode: direct" });
    await Vue.nextTick();
    assert.equal(createdOptions.useInlineViewWhenSpaceIsLimited, false);
    vm.handleChangeStyle();
    await Vue.nextTick();
    assert.deepEqual(updates.at(-1), { renderSideBySide: true });
    vm.handleSave();
    assert.equal(await pending, "mode: direct");
});

test("Shared UI: every production component bridge constructs and renders with the shipped Vue runtime", async () => {
    const components = rendererComponents();
    // Node/browser globals must not be mistaken for Vue component dependencies.
    assert.equal(Object.hasOwn(components["script-editor"].components, "Navigator"), false);
    const props = {
        "simple-input": { value: "value", suffix: "ms" },
        hint: { hint: "help" },
        navigator: { list: [] },
        "select-view": { items: [] },
        toggle: { on: false }
    };
    for (const [name, component] of Object.entries(components)) {
        assert.equal(typeof component.render, "function", name);
        const wrapper = instantiate(component, props[name]);
        await Vue.nextTick();
        assert.ok(wrapper.element, name);
        wrapper.unmount();
    }
});

test("singleton dialog replacement and app teardown settle each caller", async () => {
    const components = rendererComponents();
    for (const name of ["alert", "input", "select", "dns", "code-editor", "script-editor"]) {
        const wrapper = instantiate(components[name]);
        const replaced = assert.rejects(wrapper.vm.show({}));
        const current = assert.rejects(wrapper.vm.show({}));
        wrapper.unmount();
        await Promise.all([replaced, current]);
    }
    await Vue.nextTick();
});

test("Shared UI: Escape/Ctrl-W, toggle and select preserve public events", () => {
    const components = rendererComponents();
    const esc = instantiate(components["esc-capture"]);
    let prevented = 0,
        stopped = 0;

    const event = (values) => ({ preventDefault: () => prevented++, stopPropagation: () => stopped++, ...values });
    for (const value of [
        { key: "Escape" },
        { key: "w", ctrlKey: true },
        { keyCode: 87, metaKey: true },
        { keyCode: 87 }
    ])
        esc.vm.handleKeyDown(event(value));
    assert.equal(esc.emitted("esc").length, 3);
    assert.equal(prevented, 3);
    assert.equal(stopped, 3);
    const toggle = instantiate(components.toggle, { on: true });
    toggle.element.click();
    assert.deepEqual(toggle.emitted("change"), [[false]]);
    const select = instantiate(components["select-view"], { items: ["one", "two"] });
    select.vm.handleItemClick(1);
    assert.deepEqual(select.emitted("select"), [[1]]);
});

test("Shared UI: alert promises resolve/cancel and both locales render the actual labels", async () => {
    for (const locale of [0, 1]) {
        const wrapper = instantiate(rendererComponents({ locale }).alert);
        const alert = wrapper.vm;
        const accepted = alert.show({ title: "title", content: "body", isShowErrorBtn: true });
        await Vue.nextTick();
        const rendered = wrapper.text();
        assert.ok(rendered.includes(locale ? "Cancel" : "取消"));
        assert.ok(rendered.includes(locale ? "OK" : "确定"));
        alert.handleDone();
        assert.deepEqual(await accepted, {});
        const cancelled = alert.show({});
        const rejection = cancelled.then(
            () => false,
            () => true
        );
        alert.handleCancel();
        assert.equal(await rejection, true);
        assert.equal(alert.isShow, false);
    }
});

test("Shared UI: input validates required values before resolving", async () => {
    const input = instantiate(rendererComponents().input).vm;
    const result = input.show({ title: "input", data: [{ key: "name", value: "", required: true }] });
    await Vue.nextTick();
    input.handleDone();
    assert.equal(input.isShow, true);
    assert.ok(input.error);
    input.data[0].value = "accepted";
    input.handleDone();
    assert.deepEqual(await result, { name: "accepted" });
    await Vue.nextTick();
});

test("Shared UI: code editor validates YAML, saves scroll position and disposes its editor", async () => {
    const positions = [],
        actions = [];
    let disposed = 0;
    let editorOptions;
    const editor = {
        onDidChangeModelContent() {},
        addAction: (action) => actions.push(action),
        setSelection() {},
        setScrollTop() {},
        onDidChangeCursorSelection() {},
        focus() {},
        getScrollTop: () => 42,
        dispose: () => disposed++
    };
    const monaco = {
        editor: {
            create: (_element, options) => {
                editorOptions = options;
                return editor;
            }
        },
        languages: { registerCompletionItemProvider() {} },
        Selection: class {},
        KeyMod: { CtrlCmd: 1 },
        KeyCode: { KeyS: 2 }
    };
    const components = rendererComponents({
        monaco,
        overrides: {
            utilities: { hashText: (value) => value },
            editorLanguages: {
                getScrollPosition: () => 0,
                saveScrollPosition: (...args) => positions.push(args)
            }
        }
    });
    const vm = instantiate(components["code-editor"]).vm;
    const result = vm.show({ code: "mode: rule", language: "yaml" });
    await Vue.nextTick();
    assert.equal(editorOptions.links, false);
    assert.equal(actions[0].id, "save");
    vm.code = "mode: [";
    vm.save();
    assert.equal(vm.isShow, true);
    assert.match(vm.error, /Error/);
    vm.code = "mode: direct";
    vm.save();
    assert.deepEqual(await result, { code: "mode: direct" });
    await Vue.nextTick();
    assert.equal(disposed, 1);
    assert.deepEqual(positions, [["mode: direct", 42]]);
});

test("Shared UI: script editor uses semantic API and reports errors without leaving loading active", async () => {
    const dialogs = [],
        cache = new Map();
    let disposed = 0,
        failing = false;
    let editorOptions;
    const editor = {
        addAction() {},
        setSelection() {},
        focus() {},
        dispose: () => disposed++,
        getValue: () => "script"
    };
    const monaco = {
        editor: {
            create: (_element, options) => {
                editorOptions = options;
                return editor;
            }
        },
        languages: { registerCompletionItemProvider() {} },
        Selection: class {},
        KeyMod: { CtrlCmd: 1 },
        KeyCode: { KeyS: 2 }
    };
    const vm = instantiate(
        rendererComponents({
            monaco,
            overrides: {
                utilities: { showMessageBox: (options) => dialogs.push(options) },
                localStorageKeys: { TEST_SCRIPT_CONTENT: "script" },
                cache: { get: (key) => cache.get(key), put: (key, value) => cache.set(key, value) }
            }
        })["script-editor"]
    ).vm;
    vm.clashApi = {
        runScript: async (payload) => {
            assert.equal(payload.script, "script");
            if (failing) throw Error("offline");
            return { data: { result: "DIRECT" } };
        }
    };
    const completion = vm.show().then(
        () => false,
        () => true
    );
    await Vue.nextTick();
    assert.equal(editorOptions.links, false);
    await vm.test();
    assert.match(dialogs[0].message, /DIRECT/);
    assert.equal(cache.get("script"), "script");
    failing = true;
    await vm.test();
    assert.equal(dialogs[1].type, "error");
    assert.equal(vm.isLoading, false);
    let releaseTest;
    vm.clashApi = {
        runScript: () =>
            new Promise((resolve) => {
                releaseTest = resolve;
            })
    };
    const staleTest = vm.test();
    vm.cancel();
    releaseTest({ data: { result: "obsolete" } });
    await staleTest;
    assert.equal(dialogs.length, 2);
    assert.equal(await completion, true);
    await Vue.nextTick();
    assert.equal(disposed, 1);
});
