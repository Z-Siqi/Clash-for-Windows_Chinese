"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { Vue, mountComponent } = require("../fixtures/vue-dom");
const { h, nextTick, ref } = Vue;
const { installKeyboardNavigation } = require("../../main/src/renderer/core/ui/keyboard-navigation");
const { createEscCapture } = require("../../main/src/renderer/features/renderer-ui/components/esc-capture");
const { createToggle } = require("../../main/src/renderer/features/renderer-ui/components/toggle");
const { createHint } = require("../../main/src/renderer/features/renderer-ui/components/hint");
const { createSelectView } = require("../../main/src/renderer/features/renderer-ui/components/select-view");
const { shouldCloseWindowForShortcut } = require("../../main/src/renderer/features/home/window-shortcut-policy");

function press(key, init = {}) {
    const event = new KeyboardEvent("keydown", { key, cancelable: true, bubbles: true, ...init });
    document.activeElement.dispatchEvent(event);
    return event;
}
function mount(t, render) {
    const page = mountComponent({ render });
    t.after(page.unmount);
    const remove = installKeyboardNavigation(document);
    t.after(remove);
    return { root: page.element, remove };
}

test("arrows skip unavailable controls and a key activates exactly one enabled control", async (t) => {
    const events = [];
    const Toggle = createToggle(),
        Hint = createHint(),
        Select = createSelectView();
    const { root, remove } = mount(t, () =>
        h("main", [
            h(Toggle, { on: false, onChange: (value) => events.push(value) }),
            h(Toggle, { loading: true, onChange: () => events.push("busy") }),
            h("button", { disabled: true }),
            h("div", { inert: true }, [h("button")]),
            h("div", { hidden: true }, [h("button")]),
            h(Hint, { hint: "Update", onClick: () => events.push("update") }),
            h(Select, { items: ["first", "second"], index: 0, onSelect: (value) => events.push(value) }),
            h("input")
        ])
    );
    const [toggle, disabled] = root.querySelectorAll('[role="switch"]');
    const hint = root.querySelector(".main-hint-view");
    const [first, second] = root.querySelectorAll(".main-select-view .item");
    assert.equal(toggle.tabIndex, 0);
    assert.equal(disabled.tabIndex, -1);
    assert.equal(hint.getAttribute("aria-label"), "Update");
    toggle.focus();
    press(" ");
    press(" ", { repeat: true });
    press("ArrowDown");
    assert.equal(document.activeElement, hint);
    for (const init of [
        { ctrlKey: true },
        { metaKey: true },
        { shiftKey: true },
        { altKey: true },
        { isComposing: true },
        { repeat: true }
    ])
        press("Enter", init);
    press("Enter");
    press("ArrowRight");
    assert.equal(document.activeElement, first);
    press("End");
    assert.equal(document.activeElement, second);
    press(" ");
    press("Home");
    assert.equal(document.activeElement, first);
    assert.equal(press("ArrowLeft").defaultPrevented, false);
    assert.deepEqual(events, [true, "update", 1]);
    remove();
    press("Enter");
    assert.deepEqual(events, [true, "update", 1]);
});

test("the active dialog contains Tab, restores focus in order and ignores composition", async (t) => {
    const Dialog = createEscCapture();
    const level = ref(0);
    const { root } = mount(t, () =>
        h("main", [
            h("button", { id: "open", onClick: () => (level.value = 1) }),
            level.value
                ? h(Dialog, { onEsc: () => (level.value = 0) }, () => [
                      h("input"),
                      h("div", { role: "button", tabindex: 0, onClick: () => (level.value = 2) }, "More"),
                      level.value === 2
                          ? h(Dialog, { onEsc: () => (level.value = 1) }, () => h("button", { id: "nested" }))
                          : null
                  ])
                : null
        ])
    );
    const open = root.querySelector("#open");
    open.focus();
    open.click();
    await nextTick();
    const first = root.querySelector("input"),
        last = root.querySelector('[role="button"]');
    press("Tab", { shiftKey: true });
    assert.equal(document.activeElement, last);
    press("Tab");
    assert.equal(document.activeElement, first);
    press("Tab", { shiftKey: true });
    assert.equal(document.activeElement, last);
    press("Enter");
    await nextTick();
    assert.equal(level.value, 2);
    press("Tab");
    assert.equal(document.activeElement, root.querySelector("#nested"));
    press("Escape", { isComposing: true });
    assert.equal(level.value, 2);
    press("Escape");
    await nextTick();
    assert.equal(document.activeElement, last);
    press("w", { ctrlKey: true });
    await nextTick();
    assert.equal(document.activeElement, open);
});

test("keyboard context menus use the focused item and handle non-selectable proxy rows", (t) => {
    const events = [];
    const item = {
        tabindex: 0,
        role: "button",
        "aria-haspopup": "menu",
        onContextmenu: (event) => events.push(event.currentTarget.id),
        onClick: () => events.push("selected")
    };
    const { root } = mount(t, () =>
        h("main", { tabindex: -1, "data-keyboard-group": "" }, [
            h("div", { ...item, id: "selectable" }),
            h("div", { ...item, id: "info", "data-menu-only": "" })
        ])
    );
    root.querySelector("main").focus();
    press("ArrowDown");
    assert.equal(document.activeElement.id, "selectable");
    press("F10", { shiftKey: true });
    press("F10", { shiftKey: true, repeat: true });
    press("F10", { shiftKey: true, isComposing: true });
    press("Enter");
    press("ArrowDown");
    press(" ");
    assert.deepEqual(events, ["selectable", "selected", "info"]);
});

test("editing, native buttons, Monaco and an already handled Escape retain their own behavior", (t) => {
    const { root } = mount(t, () =>
        h("main", [
            h("input"),
            h("textarea"),
            h("select"),
            h("button"),
            h("div", { class: "monaco-editor" }, [h("div", { tabindex: 0, role: "textbox" })])
        ])
    );
    for (const control of root.querySelectorAll("input,textarea,select")) {
        control.focus();
        assert.equal(press("ArrowDown").defaultPrevented, false);
        assert.equal(press("Enter").defaultPrevented, false);
        assert.equal(shouldCloseWindowForShortcut({ target: control }), false);
        control.addEventListener("keydown", (event) => event.preventDefault(), { once: true });
        press("Escape");
        assert.equal(document.activeElement, control);
        press("Escape");
        assert.equal(document.activeElement, document.body);
    }
    root.querySelector("button").focus();
    assert.equal(press("Enter").defaultPrevented, false);
    const editor = root.querySelector('[role="textbox"]');
    editor.focus();
    assert.equal(press("Escape").defaultPrevented, false);
    assert.equal(document.activeElement, editor);
    for (const options of [{ defaultPrevented: true }, { repeat: true }, { isComposing: true }, { target: editor }])
        assert.equal(shouldCloseWindowForShortcut(options), false);
});
