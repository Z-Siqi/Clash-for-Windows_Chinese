// @ts-check
"use strict";

const { h, toDisplayString } = require("vue");

const { defineComponent, defineOptions } = require("../component");

/** @param {Pick<import("../component-dependencies").ComponentDependencies,"lodash">} dependencies */
function createSimpleInput({ lodash }) {
    const options = defineOptions({
        name: "simple-input",
        props: {
            value: [String, Number],
            placeholder: String,
            suffix: String,
            validate: Function,
            label: String,
            min: Number,
            commitOnBlur: Boolean,
            type: {
                type: String,
                default() {
                    return "text";
                }
            }
        },

        emits: ["change"],
        data() {
            return {
                emitTextChange: lodash.debounce(
                    /** @param {number|string} value */ (value) => this.$emit("change", value),
                    500
                ),
                suffixWidth: 0,
                ref: "",
                draft: /** @type {string|undefined} */ (undefined),
                validationError: ""
            };
        },
        computed: {},
        methods: {
            /** @param {{target:HTMLInputElement & {composing?:boolean},isComposing?:boolean}} event */
            handleTextChange(event) {
                const value = event.target?.value;
                if (value === undefined || event.isComposing || event.target.composing) return;
                this.validationError = this.validate?.(value) || "";
                if (this.commitOnBlur) {
                    this.draft = value;
                    return;
                }
                if (this.validationError) {
                    this.emitTextChange.cancel?.();
                    return;
                }
                this.emitTextChange(this.type === "number" && value !== "" ? parseInt(value, 10) : value);
            },
            handleBlur() {
                if (this.commitOnBlur) {
                    const value = this.draft;
                    if (value !== undefined && !this.validationError)
                        this.$emit("change", this.type === "number" ? Number(value) : value);
                    this.draft = undefined;
                    this.validationError = "";
                    return;
                }
                this.emitTextChange.flush?.();
            },
            /** @param {KeyboardEvent} event */
            handleKeydown(event) {
                if (event.isComposing || (event.key !== "Enter" && event.key !== "Escape")) return;
                if (event.key === "Escape") this.draft = undefined;
                else if (this.validationError) return;
                /** @type {HTMLInputElement} */ (event.currentTarget).blur();
            }
        },
        // Each input owns its timer; editing another field must not cancel it.

        beforeUnmount() {
            this.emitTextChange.flush?.();
            this.emitTextChange.cancel?.();
        },
        mounted() {
            this.ref = lodash.uniqueId("simple-input");
            this.$nextTick(() => {
                const suffix = /** @type {HTMLElement|undefined} */ (this.$refs[this.ref]);
                if (suffix) this.suffixWidth = suffix.clientWidth;
            });
        }
    });

    return defineComponent(
        options,
        function renderSimpleInput() {
            const viewModel = this;
            return h("div", { class: "main-simple-input" }, [
                h("input", {
                    style: {
                        paddingLeft: "10px",
                        paddingRight: `${viewModel.suffixWidth + 10}px`
                    },
                    spellcheck: "false",
                    type: viewModel.type,
                    min: viewModel.min,
                    placeholder: viewModel.placeholder,
                    "aria-label": viewModel.label,
                    "aria-invalid": String(!!viewModel.validationError),
                    title: viewModel.validationError || undefined,
                    value: viewModel.draft ?? viewModel.value,
                    onKeydown: viewModel.commitOnBlur ? viewModel.handleKeydown : undefined,
                    onInput: viewModel.handleTextChange,
                    onCompositionend: viewModel.handleTextChange,
                    onBlur: viewModel.handleBlur
                }),
                viewModel.validationError
                    ? h("span", { role: "alert", class: "text-red-500" }, [viewModel.validationError])
                    : null,
                " ",
                h("div", { ref: viewModel.ref, class: "suffix" }, [toDisplayString(viewModel.suffix)])
            ]);
        },
        "0f00486f"
    );
}

module.exports = { createSimpleInput };
