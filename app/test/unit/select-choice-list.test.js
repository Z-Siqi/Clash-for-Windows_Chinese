"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mountComponent, Vue } = require("../fixtures/vue-dom");
const { createSelect } = require("../../main/src/renderer/features/renderer-ui/components/select");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { createEscCapture } = require("../../main/src/renderer/features/renderer-ui/components/esc-capture");

function mountSelect(locale) {
    return mountComponent(
        createSelect({
            Vuex: { mapGetters: () => ({}) },
            escCaptureComponent: createEscCapture(),
            getLanguage: () => createTranslator(locale)
        })
    );
}

test("a large selection uses a bounded native list and confirms only the chosen target", async () => {
    const { vm, element, unmount } = mountSelect(1);
    const choices = Array.from({ length: 500 }, (_, index) => `node-${index}`);
    const result = vm.show({
        title: "Replace",
        items: ["Cancel", "Replace"],
        choiceItems: choices,
        choiceTitle: "Target"
    });
    await Vue.nextTick();
    const list = element.querySelector("select");
    assert.equal(list.size, 8);
    assert.equal(list.options.length, 500);
    const buttons = element.querySelectorAll(".btn");
    assert.equal(buttons.length, 2);
    list.value = "499";
    list.dispatchEvent(new Event("change"));
    assert.equal(vm.isShow, true, "choosing a target must not commit deletion");
    buttons[1].click();
    assert.deepEqual(await result, [1, 499]);
    const later = vm.show({ items: ["OK"] });
    assert.deepEqual(Array.from(vm.choiceItems), []);
    vm.handleItemSelect(0);
    assert.deepEqual(await later, [0], "ordinary dialogs preserve their existing response shape");
    unmount();
});

test("cancelling a large target list rejects without applying the highlighted item", async () => {
    const { vm, unmount } = mountSelect(0);
    const result = vm.show({ items: ["Cancel", "Replace"], choiceItems: ["DIRECT", "node"] });
    vm.choiceIndex = 1;
    vm.handleCancel();
    await assert.rejects(result);
    unmount();
});
