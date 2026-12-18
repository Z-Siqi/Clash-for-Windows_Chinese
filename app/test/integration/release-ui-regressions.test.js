"use strict";

const { mountView } = require("../fixtures/mount-view");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const Vue = require("vue");
const Vuex = require("vuex");
const { rendererComponents } = require("../fixtures/renderer-components");

function instantiate(component) {
    return mountView(component, { store: Vuex.createStore({ getters: { theme: () => "dark" } }) });
}

test("Port input Enter confirms once, validates, and leaves multiline and IME input intact", () => {
    const vm = instantiate(rendererComponents().input).vm;
    let confirmed = 0,
        prevented = 0;
    vm.isShow = true;
    vm.data = [{ key: "port", value: "7890", validate: (value) => (value === "7890" ? "" : "invalid") }];
    vm.resolve = (value) => {
        assert.deepEqual(value, { port: "7890" });
        confirmed++;
    };
    const enter = (overrides) => ({
        key: "Enter",
        keyCode: 13,
        preventDefault: () => prevented++,
        stopPropagation() {},
        ...overrides
    });
    vm.handleKeyDown(enter());
    assert.equal(confirmed, 0, "ordinary input dialogs still accept newlines");
    vm.submitOnEnter = true;
    vm.handleKeyDown(enter({ isComposing: true }));
    assert.equal(prevented, 0);
    vm.data[0].value = "65536";
    vm.handleKeyDown(enter());
    assert.equal(vm.isShow, true);
    assert.equal(vm.error, "invalid");
    vm.data[0].value = "7890";
    vm.handleKeyDown(enter());
    vm.handleKeyDown(enter({ repeat: true }));
    assert.equal(confirmed, 1);
    assert.equal(vm.isShow, false);
});

test("Script metadata retains numeric ports after real input callbacks", async () => {
    const wrapper = instantiate(rendererComponents()["script-editor"]),
        vm = wrapper.vm;
    vm.isShow = true;
    await Vue.nextTick();
    const ports = wrapper.findAll("input[type=number]");
    await ports[0].setValue("7891");
    await ports[1].setValue("8443");
    assert.equal(vm.metadata.sourcePort, 7891);
    assert.equal(vm.metadata.destinationPort, 8443);
});

test("Diff closes and component destruction release their owned Monaco models", async () => {
    let models = 0,
        editors = 0;
    const monaco = {
        editor: {
            create() {},
            createModel(code) {
                models++;
                return {
                    getValue: () => code,
                    dispose() {
                        models--;
                    }
                };
            },
            createDiffEditor() {
                editors++;
                return {
                    addAction() {},
                    setModel() {},
                    dispose() {
                        editors--;
                    }
                };
            }
        },
        languages: { registerCompletionItemProvider() {} },
        KeyMod: { CtrlCmd: 1 },
        KeyCode: { KeyS: 2 }
    };
    const wrapper = instantiate(rendererComponents({ monaco })["diff-editor"]),
        vm = wrapper.vm;
    for (let index = 0; index < 20; index++) {
        const pending = vm.show({ base: "rules: []", change: "rules: []" }).catch(() => {});
        await Vue.nextTick();
        await vm.handleCancel();
        await pending;
        await Vue.nextTick();
        assert.equal(models, 0);
        assert.equal(editors, 0);
    }
    const retired = assert.rejects(vm.show({ base: "a: 1", change: "a: 2" }));
    const current = assert.rejects(vm.show({ base: "b: 1", change: "b: 2" }));
    await retired;
    await Vue.nextTick();
    assert.equal(models, 2);
    assert.equal(editors, 1);
    wrapper.unmount();
    await current;
    assert.equal(models, 0);
    assert.equal(editors, 0);
});
