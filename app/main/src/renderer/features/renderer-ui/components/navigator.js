// @ts-check
"use strict";

const { h, renderList, toDisplayString } = require("vue");

const { defineComponent, defineOptions } = require("../component");

/** @param {Pick<import("../component-dependencies").ComponentDependencies,"lodash">} dependencies */
function createNavigator({ lodash }) {
    const options = defineOptions({
        emits: ["select"],
        name: "Navigator",
        props: {
            list: { type: /** @type {import("vue").PropType<string[]>} */ (Array), required: true },
            index: { type: Number, default: -1 },
            width: { type: String, default: "100" },
            errorIndexes: {
                type: Array,
                default() {
                    return [];
                }
            }
        },
        data() {
            return { currentHoverIndex: -1 };
        },
        watch: {
            index: lodash.debounce(
                /** @this {{isClosed:boolean,$refs:{list?:HTMLElement}}} @param {number} index */ function scrollToSelectedIndex(
                    index
                ) {
                    if (!this.isClosed || index < 0) return;
                    const listElement = this.$refs.list;
                    const itemElements = listElement?.children;
                    if (listElement && itemElements && itemElements.length > index) {
                        listElement.scrollTop = /** @type {HTMLElement} */ (itemElements[index]).offsetTop;
                    }
                },
                500
            )
        },
        computed: {
            isClosed() {
                return this.currentHoverIndex === -1;
            },
            listStyle() {
                const width = this.width || "100";
                return this.isClosed
                    ? {
                          opacity: 0.5,
                          alignItems: "center",
                          width: "20px",
                          backgroundColor: "transparent"
                      }
                    : {
                          opacity: 1,
                          width: `${width}px`,
                          right: "-10px",
                          transform: "translateX(-10px)",
                          borderLeftWidth: "1px"
                      };
            }
        },
        methods: {
            /** @param {number} index */
            handleHover(index) {
                this.currentHoverIndex = index;
            },
            /** @param {number} index */
            itemClass(index) {
                if (this.errorIndexes.includes(index)) return ["item-error"];
                if (this.currentHoverIndex === index) return ["item-hover"];
                if (index === this.index) return ["item-selected"];
                return undefined;
            }
        },
        updated() {
            /* Navigation is driven by props and click handlers. */
        }
    });

    return defineComponent(
        options,
        function renderNavigator() {
            const viewModel = this;
            return h(
                "div",
                {
                    ref: "list",
                    class: "main-proxy-navigator",
                    "data-keyboard-group": "",
                    style: viewModel.listStyle,
                    onMouseleave: () => {
                        viewModel.currentHoverIndex = -1;
                    }
                },
                renderList(viewModel.list, (item, index) =>
                    h(
                        "div",
                        {
                            key: item,
                            role: "button",
                            tabindex: 0,
                            "aria-label": item,
                            onFocus: () => viewModel.handleHover(index),
                            onBlur: () => {
                                viewModel.currentHoverIndex = -1;
                            },
                            class: ["clickable item", viewModel.itemClass(index)],
                            onMouseover: () => viewModel.handleHover(index),
                            onClick: () => viewModel.$emit("select", index)
                        },
                        [
                            `\n    ${toDisplayString(viewModel.isClosed ? viewModel.$removeEmoji(item).trim()[0] : item)}\n  `
                        ]
                    )
                )
            );
        },
        "298f5540"
    );
}

module.exports = { createNavigator };
