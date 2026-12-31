// @ts-check
"use strict";

const { h, Transition } = require("vue");

const { defineComponent, defineOptions } = require("../component");

function createToggle() {
    const options = defineOptions({
        props: { on: Boolean, loading: Boolean, disabled: Boolean, pendingOn: { type: Boolean, default: undefined } },

        emits: ["change"],
        data() {
            return {};
        },
        watch: {},
        computed: {
            displayedOn() {
                return this.loading && typeof this.pendingOn === "boolean" ? this.pendingOn : this.on;
            }
        },
        methods: {
            handleClick() {
                if (this.disabled || this.loading) return;
                this.$emit("change", !this.on);
            }
        },
        mounted() {
            /* The toggle is entirely controlled by props and click events. */
        }
    });

    return defineComponent(
        options,
        function renderToggle() {
            const viewModel = this;
            return h(
                "div",
                {
                    class: ["main", { "cfw-toggle-pending": viewModel.loading }],
                    role: "switch",
                    tabindex: viewModel.disabled || viewModel.loading ? -1 : 0,
                    "aria-checked": String(!!viewModel.on),
                    "aria-busy": String(viewModel.loading),
                    "aria-disabled": String(viewModel.disabled || viewModel.loading),
                    style: { cursor: viewModel.disabled || viewModel.loading ? "wait" : "pointer" },
                    onClick: viewModel.handleClick
                },
                [
                    viewModel.loading
                        ? h(
                              "span",
                              {
                                  class: "icon cfw-operation-spinner cfw-toggle-spinner",
                                  "aria-hidden": "true"
                              },
                              ["autorenew"]
                          )
                        : null,
                    h(
                        Transition,
                        { name: "move-right" },
                        {
                            default: () => [
                                viewModel.displayedOn
                                    ? null
                                    : h("div", { class: "text" }, [
                                          h("div", { class: "base tint-right" }),
                                          " ",
                                          h("div", { class: "base text-font text-off" })
                                      ])
                            ]
                        }
                    ),
                    " ",
                    h(
                        Transition,
                        { name: "move-left" },
                        {
                            default: () => [
                                viewModel.displayedOn
                                    ? h("div", { class: "text" }, [
                                          h("div", { class: "base text-font text-on" }),
                                          " ",
                                          h("div", { class: "base tint-left" })
                                      ])
                                    : null
                            ]
                        }
                    )
                ]
            );
        },
        "37d0be30"
    );
}

module.exports = { createToggle };
