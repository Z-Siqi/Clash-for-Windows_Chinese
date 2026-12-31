// @ts-check
"use strict";

const { h, toDisplayString } = require("vue");

const { defineComponent, defineOptions } = require("../component");

/** @param {Pick<import("../component-dependencies").ComponentDependencies,"schedule"|"cancel">} dependencies */
function createHint({ schedule = setTimeout, cancel = clearTimeout } = {}) {
    const options = defineOptions({
        name: "HintView",
        props: {
            hint: { type: String, required: true },
            position: {
                type: String,
                default: "top",
                /** @param {string} value */
                validate(value) {
                    return ["top", "bottom", "left", "right"].includes(value);
                }
            }
        },
        data() {
            return { timeoutID: /** @type {ReturnType<typeof setTimeout>|null} */ (null), isShowHint: false };
        },
        computed: {},
        methods: {
            startCounting() {
                this.stopCounting();
                this.timeoutID = schedule(() => {
                    this.isShowHint = true;
                }, 1000);
            },
            stopCounting() {
                if (this.timeoutID !== null) cancel(this.timeoutID);
                this.timeoutID = null;
                this.isShowHint = false;
            }
        },
        // A cached page can leave without dispatching mouseleave.
        deactivated() {
            this.stopCounting();
        },
        beforeUnmount() {
            this.stopCounting();
        },
        updated() {
            this.$nextTick(() => {
                try {
                    const anchorBounds = /** @type {HTMLElement} */ (this.$refs.hint).getBoundingClientRect();
                    const hintElement = /** @type {HTMLElement|undefined} */ (this.$refs["hint-text"]);
                    const hintBounds = hintElement?.getBoundingClientRect();
                    if (!hintElement || !hintBounds) return;

                    const centeredLeft = anchorBounds.x - hintBounds.width / 2 + anchorBounds.width / 2;
                    if (this.position === "top") {
                        hintElement.style.top = `${anchorBounds.y - hintBounds.height - 5}px`;
                        hintElement.style.left = `${centeredLeft}px`;
                    } else if (this.position === "bottom") {
                        hintElement.style.top = `${anchorBounds.y + anchorBounds.height + 5}px`;
                        hintElement.style.left = `${centeredLeft}px`;
                    } else if (this.position === "left") {
                        hintElement.style.top = `${anchorBounds.y - hintBounds.height / 2 + anchorBounds.height / 2}px`;
                        hintElement.style.left = `${anchorBounds.x - hintBounds.width - 5}px`;
                    } else if (this.position === "right") {
                        hintElement.style.top = `${anchorBounds.y - hintBounds.height / 2 + anchorBounds.height / 2}px`;
                        hintElement.style.left = `${anchorBounds.x + anchorBounds.width + 5}px`;
                    }
                } catch (_ignoredMissingElement) {
                    // The hint may disappear between the component update and nextTick.
                }
            });
        }
    });

    return defineComponent(
        options,
        function renderHint() {
            const viewModel = this;
            const action = Boolean(viewModel.$attrs.onClick);
            const disabled = String(viewModel.$attrs["aria-disabled"]) === "true";
            return h(
                "div",
                {
                    ref: "hint",
                    role: action ? "button" : undefined,
                    tabindex: action ? (disabled ? -1 : 0) : undefined,
                    "aria-label": action ? viewModel.hint : undefined,
                    onFocusin: viewModel.startCounting,
                    onFocusout: viewModel.stopCounting,
                    class: "main-hint-view flex flex-col justify-center items-center w-[18px] h-[18px]",
                    onMouseenter: viewModel.startCounting,
                    onMouseleave: viewModel.stopCounting
                },
                [
                    viewModel.isShowHint
                        ? h("span", { ref: "hint-text", class: "hint" }, [toDisplayString(viewModel.hint)])
                        : null,
                    " ",
                    viewModel.$slots.default?.()
                ]
            );
        },
        "6e240a95"
    );
}

module.exports = { createHint };
