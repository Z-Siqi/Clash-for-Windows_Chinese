// @ts-check
"use strict";

const { nextTick, onActivated, useTemplateRef } = require("vue");
const { onBeforeRouteLeave } = require("vue-router");

// Keep the inner scrolling pane in place as cached dashboard pages deactivate.
function useRouteScroll() {
    const content = /** @type {import("vue").TemplateRef<HTMLElement | {$el:HTMLElement}>} */ (
        useTemplateRef("mixin-scroll-content")
    );
    const element = () => (content.value && "$el" in content.value ? content.value.$el : content.value);
    let top = 0;
    onBeforeRouteLeave(() => {
        top = element()?.scrollTop || 0;
    });
    onActivated(async () => {
        await nextTick();
        const pane = element();
        if (pane) pane.scrollTo({ top, behavior: "instant" });
    });
}
module.exports = { useRouteScroll };
