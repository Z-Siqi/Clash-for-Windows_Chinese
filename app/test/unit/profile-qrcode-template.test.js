"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mountView } = require("../fixtures/mount-view");
const Vue = require("vue");
const Vuex = require("vuex");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const { createServerPage } = require("../../main/src/renderer/features/profiles/server-page");

function fixture() {
    const language = Vue.reactive({ index: 1 });
    const labels = createTranslator(() => language.index);
    const encoded = [],
        opened = [];
    const Page = createServerPage({
        defineComponent,
        Vuex,
        getLanguage: () => labels,
        workflow: {},
        qrcode: {
            toDataURL: async (value) => {
                encoded.push(value);
                return "data:image/png;base64,fixture";
            }
        },
        shortenText: (value) => value,
        confirmOpenExternal: (value) => {
            opened.push(value);
        }
    });
    const view = mountView(Page.components.QRCodeView, { props: { url: "https://fixture.invalid/profile" } });
    return { view, language, encoded, opened };
}

test("the compiled QR template retains scoped markup, scheme toggling and explicit external-link action", async () => {
    const f = fixture();
    await Vue.nextTick();
    await Vue.nextTick();
    assert.equal(f.view.attributes("data-v-2c37fa0d"), "");
    assert.equal(f.view.find("img").attributes("src"), "data:image/png;base64,fixture");
    assert.deepEqual(f.encoded, ["clash://install-config?url=https%3A%2F%2Ffixture.invalid%2Fprofile"]);
    await f.view.find(".btn").trigger("click");
    assert.deepEqual(f.encoded, [
        "clash://install-config?url=https%3A%2F%2Ffixture.invalid%2Fprofile",
        "https://fixture.invalid/profile"
    ]);
    assert.equal(f.view.find(".url").text(), "https://fixture.invalid/profile");
    await f.view.find(".url").trigger("click");
    assert.deepEqual(f.opened, ["https://fixture.invalid/profile"]);
    assert.equal(f.view.emitted("hide"), undefined);
    await f.view.trigger("click");
    assert.equal(f.view.emitted("hide").length, 1);
});

test("QR labels update without resetting the chosen scheme or loaded image", async () => {
    const f = fixture();
    await f.view.find(".btn").trigger("click");
    const before = f.view.find(".btn").text();
    const url = f.view.vm.finalURL,
        source = f.view.vm.src;
    f.language.index = 0;
    await Vue.nextTick();
    assert.notEqual(f.view.find(".btn").text(), before);
    assert.equal(f.view.find(".btn").text(), "包括 跳转方案");
    assert.equal(f.view.vm.finalURL, url);
    assert.equal(f.view.vm.src, source);
    assert.equal(f.view.vm.isWithSheme, false);
});
