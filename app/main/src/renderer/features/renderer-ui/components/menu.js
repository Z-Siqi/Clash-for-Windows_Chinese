// @ts-check
"use strict";

const { h, resolveComponent, renderList, toDisplayString } = require("vue");

const { defineComponent, defineOptions } = require("../component");

/** @typedef {{text?:string,icon?:string,disabled?:boolean,hide?:boolean,click:()=>unknown}} MenuItem */
/** @param {Pick<import("../component-dependencies").ComponentDependencies,"escCaptureComponent"|"getLanguage">} dependencies */
function createMenu({ escCaptureComponent, getLanguage }) {
    const options = defineOptions({
        name: "MenuView",

        components: { EscCapture: escCaptureComponent },
        data() {
            return {
                isShow: false,
                options: { clientX: 0, clientY: 0 },
                items: /** @type {MenuItem[]} */ ([]),
                contentStyles: {},
                isScrollBottom: true
            };
        },
        watch: {
            isShow(isVisible) {
                this.$nextTick(() => {
                    if (!isVisible || !(/** @type {HTMLElement} */ (this.$refs.menu))) return;

                    const menuElement = /** @type {HTMLElement} */ (this.$refs.menu);
                    const windowElement = /** @type {{$el:HTMLElement}|undefined} */ (this.$refs.window)?.$el;
                    if (!windowElement) return;
                    const availableHeight = windowElement.clientHeight + 25;
                    const { clientX, clientY } = this.options;
                    const styles = {};

                    if (clientY + menuElement.clientHeight <= availableHeight - 10) {
                        styles.top = `${clientY}px`;
                    } else if (clientY - menuElement.clientHeight >= 10) {
                        styles.top = `${clientY - menuElement.clientHeight}px`;
                    } else {
                        styles.top = `${clientY}px`;
                        styles.height = `${availableHeight - clientY - 10}px`;
                        this.isScrollBottom = false;
                    }
                    styles.left =
                        clientX + menuElement.clientWidth <= windowElement.clientWidth
                            ? `${clientX}px`
                            : `${clientX - menuElement.clientWidth}px`;
                    this.contentStyles = styles;
                });
            }
        },
        computed: {},
        methods: {
            /** @param {MenuItem[]} items @param {{clientX:number,clientY:number}} options */
            show(items = [], options = { clientX: 0, clientY: 0 }) {
                this.items = items;
                this.options = options;
                this.isShow = true;
                this.contentStyles = {};
                this.isScrollBottom = true;
            },
            handleCancel() {
                this.isShow = false;
            },
            /** @param {MenuItem} item */
            async handleItemSelect(item) {
                if (!item || item.disabled || item.hide) return;
                this.isShow = false;
                try {
                    return await item.click();
                } catch (error) {
                    // Select/input cancellation rejects without an Error. Keep
                    // genuine asynchronous menu failures visible to the user.
                    if (error && this.$alert)
                        await this.$alert({
                            title: getLanguage().failed(),
                            content: error instanceof Error ? error.message : String(error)
                        }).catch(() => {
                            /* The action failure was shown; closing its alert is expected. */
                        });
                }
            },
            /** @param {{target:HTMLElement}} event */
            handleMenuScroll(event) {
                const menuElement = event.target;
                this.isScrollBottom = menuElement.scrollTop + menuElement.clientHeight >= menuElement.scrollHeight - 20;
            }
        }
    });

    return defineComponent(
        options,
        function renderMenu() {
            const viewModel = this;
            const labels = getLanguage();
            if (!viewModel.isShow) return null;

            return h(
                resolveComponent("EscCapture"),
                {
                    ref: "window",
                    class: "main-menu-view-plugin",
                    onEsc: viewModel.handleCancel,
                    onMousedown: viewModel.handleCancel
                },
                {
                    default: () => [
                        h(
                            "div",
                            {
                                class: "card-main",
                                onMousedown: (event) => event.stopPropagation()
                            },
                            [
                                h(
                                    "div",
                                    {
                                        ref: "menu",
                                        class: "card-content",
                                        role: "menu",
                                        style: viewModel.contentStyles,
                                        onScroll: viewModel.handleMenuScroll
                                    },
                                    [
                                        renderList(viewModel.items, (item) => [
                                            item.disabled
                                                ? h("div", { key: item.text, class: "item-disabled" }, [
                                                      h("div", [toDisplayString(item.text)])
                                                  ])
                                                : item.hide
                                                  ? null
                                                  : h(
                                                        "div",
                                                        {
                                                            key: item.text,
                                                            class: "item clickable",
                                                            role: "menuitem",
                                                            tabindex: 0,
                                                            onClick: () => viewModel.handleItemSelect(item)
                                                        },
                                                        [
                                                            h("span", { class: "icon text-white mr-[15px] text-sm" }, [
                                                                toDisplayString(item.icon)
                                                            ]),
                                                            " ",
                                                            h("div", [toDisplayString(item.text)])
                                                        ]
                                                    )
                                        ]),
                                        " ",
                                        viewModel.isScrollBottom
                                            ? null
                                            : h(
                                                  "div",
                                                  {
                                                      class: "indicator bg-[#6f6f6f] text-white"
                                                  },
                                                  [
                                                      h("span", { class: "text-xs" }, [labels.scrollViewMore()]),
                                                      h("span", { class: "icon text-white" }, ["arrow_drop_down"])
                                                  ]
                                              )
                                    ]
                                )
                            ]
                        )
                    ]
                }
            );
        },
        "00ec68dc"
    );
}

module.exports = { createMenu };
