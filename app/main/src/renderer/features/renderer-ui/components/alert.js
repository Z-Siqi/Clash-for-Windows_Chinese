// @ts-check
"use strict";

const { h, resolveComponent, toDisplayString } = require("vue");

const { defineComponent, defineOptions } = require("../component");
const { useDialogRequest } = require("../dialog-request");

/** @param {Pick<import("../component-dependencies").ComponentDependencies,"Vuex"|"escCaptureComponent"|"getLanguage">} dependencies */
function createAlert({ Vuex, escCaptureComponent, getLanguage }) {
    const options = defineOptions({
        setup: useDialogRequest,
        components: { EscCapture: escCaptureComponent },
        name: "AlertView",

        data() {
            return {
                isShow: false,
                content: "",
                title: /** @type {string|null} */ (null),
                isShowErrorBtn: false
            };
        },
        computed: {
            ...Vuex.mapGetters(["theme"])
        },
        methods: {
            /** @param {{title?:string|null,content?:string,isShowErrorBtn?:boolean}} options */
            show({ title = null, content = "", isShowErrorBtn = false }) {
                this.isShow = true;
                this.title = title;
                this.content = content;
                this.isShowErrorBtn = isShowErrorBtn;
                return this.beginDialog();
            },
            /** @param {KeyboardEvent} event */
            handleKeyDown(event) {
                if (event.keyCode === 13) this.handleDone();
            },
            handleCancel() {
                this.isShow = false;
                this.reject();
            },
            handleDone() {
                this.isShow = false;
                this.resolve({});
            }
        }
    });

    return defineComponent(
        options,
        function renderAlert() {
            const viewModel = this;
            const labels = getLanguage();
            if (!viewModel.isShow) return null;

            return h(
                resolveComponent("EscCapture"),
                {
                    class: ["main-alert-view-plugin bg-[color:var(--mask-c)]", [`theme-${viewModel.theme}`]],
                    onEsc: viewModel.handleCancel,
                    onMousedown: viewModel.handleCancel
                },
                {
                    default: () => [
                        h(
                            "div",
                            {
                                class: "card-main bg-[color:var(--bgc)] text-[color:var(--fgc)]",
                                onMousedown: (event) => event.stopPropagation()
                            },
                            [
                                h("div", { class: "card-content" }, [
                                    h("div", { class: "content-title" }, [
                                        toDisplayString(viewModel.title ?? labels.error())
                                    ]),
                                    " ",
                                    h("div", { class: "content-content" }, [toDisplayString(viewModel.content)]),
                                    " ",
                                    h("div", { class: "card-btns" }, [
                                        viewModel.isShowErrorBtn
                                            ? h(
                                                  "div",
                                                  {
                                                      role: "button",
                                                      tabindex: 0,
                                                      class: "btn btn-cancel",
                                                      onClick: viewModel.handleCancel
                                                  },
                                                  [`\n          ${labels.cancel()}\n        `]
                                              )
                                            : null,
                                        " ",
                                        h(
                                            "div",
                                            {
                                                role: "button",
                                                tabindex: 0,
                                                class: "btn btn-ok",
                                                onClick: viewModel.handleDone
                                            },
                                            [labels.ok()]
                                        )
                                    ])
                                ])
                            ]
                        )
                    ]
                }
            );
        },
        "12619986"
    );
}

module.exports = { createAlert };
