// @ts-check
"use strict";

const { h, resolveComponent, toDisplayString, renderList, withDirectives, vModelText } = require("vue");

const { defineComponent, defineOptions } = require("../component");
const { useDialogRequest } = require("../dialog-request");

/** @typedef {{key:string,name:string,value:string,required?:boolean,placeholder?:string,validate?:(value:string)=>string}} InputField */
/** @param {Pick<import("../component-dependencies").ComponentDependencies,"Vuex"|"escCaptureComponent"|"getLanguage">} dependencies */
function createInput({ Vuex, escCaptureComponent, getLanguage }) {
    const labels = getLanguage();
    const options = defineOptions({
        setup: useDialogRequest,
        components: { EscCapture: escCaptureComponent },
        name: "InputView",

        data() {
            return {
                data: /** @type {InputField[]} */ ([]),
                isShow: false,
                error: "",
                title: "",
                hint: "",
                confirmText: /** @type {string|null} */ (null),
                submitOnEnter: false
            };
        },
        watch: {},
        computed: {
            ...Vuex.mapGetters(["theme"])
        },
        methods: {
            /** @param {{data?:InputField[],title?:string,hint?:string,confirmText?:string|null,submitOnEnter?:boolean}} options */
            show({ data = [], title = "", hint = "", confirmText = null, submitOnEnter = false }) {
                this.error = "";
                this.isShow = true;
                this.data = data;
                this.title = title;
                this.hint = hint;
                this.confirmText = confirmText;
                this.submitOnEnter = submitOnEnter;
                this.$nextTick(() => {
                    for (const index in data) {
                        const textarea = /** @type {HTMLTextAreaElement|undefined} */ (this.$refs[`ta${index}`]);
                        if (!textarea) continue;
                        textarea.style.height = `${textarea.scrollHeight + 2}px`;
                    }
                });
                return this.beginDialog();
            },
            /** @param {{target:HTMLTextAreaElement|null}} event */
            handleTextareaInput(event) {
                const textarea = event.target;
                if (!textarea) return;
                textarea.style.height = "";
                textarea.style.height = `${textarea.scrollHeight + 2}px`;
            },
            /** @param {KeyboardEvent} event */
            handleKeyDown(event) {
                if (
                    !this.submitOnEnter ||
                    event.isComposing ||
                    event.keyCode === 229 ||
                    !(event.key === "Enter" || event.keyCode === 13)
                )
                    return;
                event.preventDefault();
                event.stopPropagation();
                if (!event.repeat) this.handleDone();
            },
            handleCancel() {
                this.isShow = false;
                this.reject();
            },
            handleDone() {
                const missingRequiredValue = this.data.some(
                    (item) => item.required && (item.value == null || String(item.value).trim() === "")
                );
                if (missingRequiredValue) {
                    this.error = labels.requiredFieldMissing();
                    return;
                }

                const invalidItem = this.data.find(
                    (item) =>
                        Object.prototype.hasOwnProperty.call(item, "validate") &&
                        item.validate &&
                        item.validate(item.value) !== ""
                );
                if (invalidItem?.validate) {
                    this.error = invalidItem.validate(invalidItem.value);
                    return;
                }

                this.isShow = false;
                /** @type {Record<string,string>} */
                const values = {};
                this.data.forEach((item) => {
                    if (item.value !== "") values[item.key] = item.value;
                });
                this.resolve(values);
            }
        }
    });

    return defineComponent(
        options,
        function renderInput() {
            const viewModel = this;
            if (!viewModel.isShow) return null;

            return h(
                resolveComponent("EscCapture"),
                {
                    class: ["main-input-view-plugin bg-[color:var(--mask-c)]", [`theme-${viewModel.theme}`]],
                    onEsc: viewModel.handleCancel,
                    onKeydown: viewModel.handleKeyDown,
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
                                    h("div", { class: "content-title" }, [toDisplayString(viewModel.title)]),
                                    " ",
                                    viewModel.hint
                                        ? h("div", { class: "content-hint" }, [toDisplayString(viewModel.hint)])
                                        : null,
                                    " ",
                                    h(
                                        "div",
                                        { class: "content-items" },
                                        renderList(viewModel.data, (item, index) =>
                                            h(
                                                "div",
                                                {
                                                    key: index,
                                                    class: "content-item"
                                                },
                                                [
                                                    h("div", { class: "item-key" }, [
                                                        `\n            ${toDisplayString(item.name)}\n            `,
                                                        item.required ? h("span", ["*"]) : null
                                                    ]),
                                                    " ",
                                                    withDirectives(
                                                        h("textarea", {
                                                            ref: `ta${index}`,
                                                            class: "border-[1px] border-[color:var(--bc)]",
                                                            type: "text",
                                                            rows: "1",
                                                            spellcheck: "false",
                                                            placeholder: item.placeholder,
                                                            "onUpdate:modelValue": /** @param {string} value */ (
                                                                value
                                                            ) => {
                                                                item.value = value;
                                                            },
                                                            onInput: viewModel.handleTextareaInput
                                                        }),
                                                        [[vModelText, item.value]]
                                                    )
                                                ]
                                            )
                                        )
                                    ),
                                    " ",
                                    viewModel.error
                                        ? h("div", { class: "error-hint" }, [toDisplayString(viewModel.error)])
                                        : null,
                                    " ",
                                    h("div", { class: "card-btns" }, [
                                        h(
                                            "div",
                                            {
                                                role: "button",
                                                tabindex: 0,
                                                class: "btn btn-cancel",
                                                onClick: viewModel.handleCancel
                                            },
                                            [labels.cancel()]
                                        ),
                                        " ",
                                        h(
                                            "div",
                                            {
                                                role: "button",
                                                tabindex: 0,
                                                class: "btn btn-ok",
                                                onClick: viewModel.handleDone
                                            },
                                            [
                                                toDisplayString(
                                                    viewModel.confirmText == null ? labels.ok() : viewModel.confirmText
                                                )
                                            ]
                                        )
                                    ])
                                ])
                            ]
                        )
                    ]
                }
            );
        },
        "15034054"
    );
}

module.exports = { createInput };
