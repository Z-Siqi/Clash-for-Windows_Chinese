// @ts-check
"use strict";

const { h, renderList, toDisplayString } = require("vue");

const { defineComponent, defineOptions } = require("../component");

function createSelectView() {
    const options = defineOptions({
        name: "SelectView",
        props: {
            items: /** @type {import("vue").PropType<string[]>} */ (Array),
            index: {
                type: Number,
                default() {
                    return 0;
                }
            }
        },

        emits: ["select"],
        data() {
            return {};
        },
        computed: {},
        methods: {
            /** @param {number} index */
            handleItemClick(index) {
                this.$emit("select", index);
            },
            /** @param {number} index */
            itemClass(index) {
                const classes = ["item", `item-${index % 2 === 0 ? "double" : "single"}`];
                if (index === this.index) classes.push("item-selected");
                if (index === 0) classes.push("item-first");
                else if (index === (this.items?.length ?? 0) - 1) classes.push("item-last");
                return classes;
            }
        }
    });

    return defineComponent(
        options,
        function renderSelectView() {
            const viewModel = this;
            return h(
                "div",
                { class: ["main-select-view"], "data-keyboard-group": "" },
                renderList(viewModel.items || [], (item, index) =>
                    h(
                        "div",
                        {
                            key: index,
                            role: "button",
                            tabindex: 0,
                            "aria-pressed": String(index === viewModel.index),
                            class: viewModel.itemClass(index),
                            onClick: () => viewModel.handleItemClick(index)
                        },
                        [`\n    ${toDisplayString(item)}\n  `]
                    )
                )
            );
        },
        "e458e7bc"
    );
}

module.exports = { createSelectView };
