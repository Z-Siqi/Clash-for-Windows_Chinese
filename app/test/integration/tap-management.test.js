"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { mountComponent, Vue } = require("../fixtures/vue-dom");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { defineComponent } = require("../../main/src/renderer/features/renderer-ui/component");
const { createTapViews } = require("../../main/src/renderer/features/clash-core/tap-management-view");
const { createEscCapture } = require("../../main/src/renderer/features/renderer-ui/components/esc-capture");

const Hint = {
    inheritAttrs: false,
    setup(_props, { slots }) {
        return () => slots.default?.();
    }
};

function mountTapView(language, listeners = {}) {
    const labels = createTranslator(language);
    const { TapManagementView } = createTapViews({
        defineComponent,
        EscCapture: createEscCapture(),
        Hint,
        getLanguage: () => labels
    });
    const props = Vue.reactive({ mode: "mixin", installed: true, allowMulticast: false, busy: false });
    const mounted = mountComponent({ render: () => Vue.h(TapManagementView, { ...props, ...listeners }) });
    return { ...mounted, props, labels };
}

test("TAP Manage renders three segmented actions in both languages and blocks changes while busy", async () => {
    for (const language of [0, 1]) {
        const changes = [],
            actions = [];
        const { element, props, labels, unmount } = mountTapView(language, {
            onChangeMode: (mode) => changes.push(mode),
            onAction: (action) => actions.push(action)
        });
        const segments = [...element.querySelectorAll("button[data-tap-mode]")];
        assert.deepEqual(
            segments.map((node) => node.textContent),
            [labels.enable(), labels.tapMixinOnly(), labels.tapDisable()]
        );
        assert.deepEqual(
            segments.map((node) => node.getAttribute("aria-pressed")),
            ["false", "true", "false"]
        );
        segments[0].click();
        segments[1].click();
        assert.deepEqual(changes, ["enabled"]);
        props.busy = true;
        await Vue.nextTick();
        segments[2].click();
        assert.deepEqual(changes, ["enabled"]);
        element.querySelector(".cfw-tap-actions button").click();
        assert.deepEqual(actions, []);
        assert.match(element.querySelector(".cfw-tap-examples").textContent, /"cfw-tap": true/);
        unmount();
    }
});

test("TAP icon color reflects installation while Router, Router Off and lock reflect permission", () => {
    const { TapStatusIcon } = createTapViews({ defineComponent, Hint, getLanguage: () => createTranslator(0) });
    for (const installed of [true, false, null])
        for (const mode of ["enabled", "mixin", "disabled"]) {
            const { element, unmount } = mountComponent(TapStatusIcon, { props: { installed, mode } });
            const container = element.querySelector('[role="img"]');
            assert.equal(container.style.color, installed === true ? "rgb(19, 175, 66)" : "rgb(139, 146, 153)");
            const icons = Array.from(container.querySelectorAll(".icon"), (node) => node.textContent);
            assert.equal(icons.includes("lock"), installed === true && mode === "mixin");
            assert.equal(icons.includes("router"), installed === true && mode !== "disabled");
            assert.equal(
                Boolean(container.querySelector(".cfw-tap-router-locked")),
                installed === true && mode === "mixin"
            );
            assert.equal(icons.includes("help_outline"), installed === null);
            if (installed === null)
                assert.equal(container.getAttribute("aria-label"), createTranslator(0).tapStatusUnknown());
            assert.equal(
                Boolean(container.querySelector("svg")),
                installed === false || (installed === true && mode === "disabled")
            );
            assert.ok(container.getAttribute("aria-label"));
            unmount();
        }
});

test("TAP multicast compatibility is opt-in, explains the loop risk and ignores busy changes", async () => {
    for (const language of [0, 1]) {
        const changes = [];
        const { element, props, labels, unmount } = mountTapView(language, {
            onChangeMulticast: (value) => changes.push(value)
        });
        const checkbox = element.querySelector('input[type="checkbox"]');
        assert.equal(checkbox.checked, false);
        assert.ok(element.textContent.includes(labels.tapAllowMulticastDescribe()));
        checkbox.click();
        assert.deepEqual(changes, [true]);
        props.allowMulticast = true;
        await Vue.nextTick();
        assert.equal(checkbox.checked, true);
        props.busy = true;
        await Vue.nextTick();
        assert.equal(checkbox.disabled, true);
        checkbox.checked = false;
        checkbox.dispatchEvent(new Event("change"));
        assert.deepEqual(changes, [true]);
        unmount();
    }
});
