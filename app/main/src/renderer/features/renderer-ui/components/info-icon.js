// @ts-check
"use strict";

const { h } = require("vue");

const { defineComponent, defineOptions } = require("../component");

/** @param {Pick<import("../component-dependencies").ComponentDependencies,"utilities"|"window"|"schedule"|"cancel">} dependencies */
function createInfoIcon({ utilities, window, schedule = setTimeout, cancel = clearTimeout }) {
    const options = defineOptions({
        name: "info-icon",
        props: { rounded: { type: Boolean, default: false } },
        data() {
            return {
                isShowContent: false,
                timeoutID: /** @type {ReturnType<typeof setTimeout>|null} */ (null),
                contentPosition: { top: "-1000px", left: "-1000px" }
            };
        },
        computed: {},
        watch: {
            isShowContent(isVisible) {
                if (!isVisible) {
                    this.contentPosition = { top: "-1000px", left: "-1000px" };
                    return;
                }

                const iconBounds = /** @type {HTMLElement} */ (this.$refs.icon).getBoundingClientRect();
                const contentElement = /** @type {HTMLElement} */ (this.$refs.content);
                const fitsBelow = iconBounds.y + 20 + contentElement.offsetHeight < window.innerHeight;
                this.contentPosition = {
                    top: `${fitsBelow ? iconBounds.y : iconBounds.y + 20 - contentElement.offsetHeight}px`,
                    left: `${iconBounds.x + 20}px`
                };
            }
        },
        methods: {
            handleMouseEnter() {
                if (this.timeoutID !== null) cancel(this.timeoutID);
                this.timeoutID = schedule(() => {
                    this.isShowContent = true;
                }, 500);
            },
            handleMouseLeave() {
                this.isShowContent = false;
                if (this.timeoutID !== null) cancel(this.timeoutID);
                this.timeoutID = null;
            },
            /** @param {{target?:{href?:string}}} event */
            handleContentClick(event) {
                const url = event.target?.href;
                if (url) utilities.confirmOpenExternal(url);
            }
        },
        beforeUnmount() {
            this.handleMouseLeave();
        }
    });

    return defineComponent(
        options,
        function renderInfoIcon() {
            const viewModel = this;
            return h(
                "div",
                {
                    class: "info-icon-main",
                    tabindex: 0,
                    onFocusin: viewModel.handleMouseEnter,
                    onFocusout: (/** @type {FocusEvent} */ event) => {
                        if (!viewModel.$el.contains(event.relatedTarget)) viewModel.handleMouseLeave();
                    },
                    onMouseenter: viewModel.handleMouseEnter,
                    onMouseleave: viewModel.handleMouseLeave
                },
                [
                    h(
                        "div",
                        {
                            ref: "content",
                            class: "content",
                            inert: !viewModel.isShowContent,
                            style: {
                                ...viewModel.contentPosition,
                                borderRadius: viewModel.rounded ? "8px" : undefined
                            },
                            onClick: viewModel.handleContentClick
                        },
                        [viewModel.$slots.default?.()]
                    ),
                    " ",
                    h(
                        "span",
                        {
                            ref: "icon",
                            class: "icon pr-1 text-base text-[color:var(--general-settings-icon-c)] opacity-70"
                        },
                        ["info"]
                    )
                ]
            );
        },
        "d4bbbea2"
    );
}

module.exports = { createInfoIcon };
