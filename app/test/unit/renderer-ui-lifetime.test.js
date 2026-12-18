"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mountComponent, Vue } = require("../fixtures/vue-dom");
const { createHint } = require("../../main/src/renderer/features/renderer-ui/components/hint");
const { createInfoIcon } = require("../../main/src/renderer/features/renderer-ui/components/info-icon");
const { installEditorLanguage } = require("../../main/src/renderer/features/renderer-ui/editor-language");

test("KeepAlive deactivation clears visible hints and delayed hover callbacks", async () => {
    const active = Vue.ref(true);
    const timers = new Map();
    const Hint = createHint({
        schedule: (callback) => timers.set(1, callback) && 1,
        cancel: (id) => timers.delete(id)
    });
    const { element, unmount } = mountComponent({
        render: () => Vue.h(Vue.KeepAlive, null, () => (active.value ? Vue.h(Hint, { hint: "status" }) : null))
    });
    for (const visible of [false, true]) {
        element.querySelector(".main-hint-view").dispatchEvent(new window.MouseEvent("mouseenter"));
        assert.equal(timers.size, 1);
        if (visible) timers.get(1)();
        await Vue.nextTick();
        assert.equal(!!element.querySelector(".hint"), visible);
        active.value = false;
        await Vue.nextTick();
        assert.equal(timers.size, 0);
        active.value = true;
        await Vue.nextTick();
        assert.equal(element.querySelector(".hint"), null);
    }
    unmount();
});

test("hover timers are cancelled on repeated entry and unmount", () => {
    for (const kind of ["hint", "info"]) {
        let next = 0;
        const timers = new Map();
        const schedule = (callback) => {
            const id = next++;
            timers.set(id, callback);
            return id;
        };
        const cancel = (id) => timers.delete(id);
        const component =
            kind === "hint"
                ? createHint({ schedule, cancel })
                : createInfoIcon({ schedule, cancel, window, utilities: { confirmOpenExternal() {} } });
        const mounted = mountComponent(component, { props: kind === "hint" ? { hint: "test" } : {} });
        const enter = kind === "hint" ? () => mounted.vm.startCounting() : () => mounted.vm.handleMouseEnter();
        enter();
        enter();
        assert.equal(timers.size, 1);
        mounted.unmount();
        assert.equal(timers.size, 0);
    }
});

test("Monaco registration failures release every registration already created", () => {
    for (const failAt of [1, 2, 3, 4]) {
        const released = [];
        let count = 0;
        const register = () => {
            const id = ++count;
            if (id === failAt) throw Error("registration failed");
            return {
                dispose() {
                    released.push(id);
                    if (id === 1) throw Error("dispose failed");
                }
            };
        };
        const monaco = {
            languages: {
                CompletionItemKind: { Snippet: 1, Keyword: 2 },
                CompletionItemInsertTextRule: { InsertAsSnippet: 1 },
                registerCompletionItemProvider: register,
                registerCodeLensProvider: register
            },
            editor: { registerCommand: register }
        };
        assert.throws(() => installEditorLanguage({ monaco, labels: {} }), /registration failed/);
        assert.deepEqual(
            released,
            Array.from({ length: failAt - 1 }, (_, index) => index + 1)
        );
    }
});
