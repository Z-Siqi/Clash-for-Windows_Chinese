// @ts-check
"use strict";

const { render: renderSettingSection } = require("./section.template.html");
const { render: renderKeyCapture } = require("./key-capture.template.html");
const { render: renderMoreHint } = require("./more-hint.template.html");
const { render: renderSeparator } = require("./separator.template.html");
const { render: renderTrayOrder } = require("./tray-order.template.html");

/** @typedef {{isRecording:boolean,keyChain:string[],value:string,placeholder?:string,shortcut:string,$emit:(event:"change",value:string)=>void}} KeyCaptureView */
/** @typedef {{array:string[][],arr:string[][],$emit:(event:"drag",value:string[][])=>void}} TrayOrderView */
/** @param {{defineComponent:import("../../core/ui/component-contract").DefineComponent,draggable:import("vue").Component,getLanguage:()=>import("./settings-page-contract").SettingsLabels,setShortcutRecording?:(active:boolean)=>unknown}} dependencies */
function createSettingsPageComponents({
    defineComponent,
    draggable,
    getLanguage,
    setShortcutRecording = (_active) => {
        /* Hosts without global shortcuts need no recording notification. */
    }
}) {
    const Section = defineComponent(
        {
            name: "setting-section",
            props: { title: String }
        },
        renderSettingSection,
        "18adce47"
    );

    const KeyCapture = defineComponent(
        {
            name: "key-capture",
            props: {
                value: { type: String, default: "" },
                placeholder: String
            },

            emits: ["change"],
            data() {
                return { isRecording: false, keyChain: /** @type {string[]} */ ([]) };
            },
            watch: {
                /** @this {KeyCaptureView} @param {string} value */
                value(value) {
                    if (!this.isRecording) this.keyChain = String(value || "").split("+");
                },
                /** @this {KeyCaptureView} @param {boolean} value */
                isRecording(value) {
                    if (!value) {
                        setShortcutRecording(false);
                        this.$emit("change", this.shortcut);
                    }
                }
            },
            computed: {
                labels() {
                    return getLanguage();
                },
                /** @this {KeyCaptureView} */
                shortcut() {
                    return this.keyChain.join("+");
                },
                /** @this {KeyCaptureView} */
                hint() {
                    return this.isRecording ? getLanguage().recording() : this.placeholder;
                }
            },
            methods: {
                /** @this {KeyCaptureView} @param {KeyboardEvent} event */
                handleKeyDown(event) {
                    if (!this.isRecording) return;
                    if (event.keyCode === 13) this.isRecording = false;
                    else if (event.key && !event.repeat) {
                        const keys = /** @type {Record<string,string>} */ ({
                            ArrowUp: "Up",
                            ArrowDown: "Down",
                            ArrowLeft: "Left",
                            ArrowRight: "Right",
                            " ": "Space",
                            "+": "Plus"
                        });
                        const key = keys[event.key] || event.key;
                        if (!this.keyChain.includes(key)) this.keyChain.push(key);
                    }
                },
                /** @this {KeyCaptureView} */
                handleClick() {
                    setShortcutRecording(true);
                    this.keyChain = [];
                    this.isRecording = true;
                },
                /** @this {KeyCaptureView} */
                handleBlur() {
                    this.isRecording = false;
                }
            },
            mounted() {
                this.keyChain = this.value.split("+");
            },
            beforeUnmount() {
                if (this.isRecording) setShortcutRecording(false);
            }
        },
        renderKeyCapture,
        "2ddf36e7"
    );

    const MoreHint = defineComponent(
        {
            emits: ["click"],
            name: "more-hint",
            props: {
                text: String,
                clickable: { type: Boolean, default: true }
            }
        },
        renderMoreHint,
        "6a8f4af4"
    );

    const Separator = defineComponent({ name: "separator" }, renderSeparator, "26bdfd95");

    const TrayOrder = defineComponent(
        {
            components: { draggable },
            computed: {
                labels() {
                    return getLanguage();
                }
            },
            name: "TrayOrder",
            props: {
                arr: { type: Array, default: () => [[], []] }
            },

            emits: ["drag"],
            watch: {
                arr: {
                    deep: true,
                    /** @this {TrayOrderView} @param {string[][]} value */
                    handler(value) {
                        this.array = value;
                    }
                }
            },
            data() {
                return { array: this.arr };
            },
            methods: {
                /** @this {TrayOrderView} */
                handleDrag() {
                    this.$emit("drag", this.array);
                }
            }
        },
        renderTrayOrder,
        "40749f51"
    );

    return { Section, KeyCapture, MoreHint, Separator, TrayOrder };
}

module.exports = { createSettingsPageComponents };
