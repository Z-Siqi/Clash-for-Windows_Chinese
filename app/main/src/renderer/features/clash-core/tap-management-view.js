// @ts-check
"use strict";
const { defineComponent: defineOptions } = require("vue");

const { render: renderTapStatusIcon } = require("./tap-status-icon.template.html");
const { render: renderTapManagementView } = require("./tap-management-view.template.html");

const { TAP_MODES } = require("../../../shared/core/network/legacy-tap-policy");

// Google Material Symbols Router Off, Apache-2.0; bundled inline for offline use.
// https://fonts.gstatic.com/s/i/short-term/release/materialsymbolsoutlined/router_off/default/24px.svg
const ROUTER_OFF =
    "m570-630-58-58q26-24 58-38t70-14q38 0 70 14t58 38l-58 58q-14-14-31.5-22t-38.5-8q-21 0-38.5 8T570-630ZM470-730l-56-56q44-44 102-69t124-25q66 0 124 25t102 69l-56 56q-33-33-76.5-51.5T640-800q-50 0-93.5 18.5T470-730Zm370 496L600-474v-126h80v160h80q33 0 56.5 23.5T840-360v126Zm-640 34h446L486-360H200v160ZM791-55l-65-65H200q-33 0-56.5-23.5T120-200v-160q0-33 23.5-56.5T200-440h206L55-791l57-57 736 736-57 57ZM251.5-251.5Q240-263 240-280t11.5-28.5Q263-320 280-320t28.5 11.5Q320-297 320-280t-11.5 28.5Q297-240 280-240t-28.5-11.5Zm140 0Q380-263 380-280t11.5-28.5Q403-320 420-320t28.5 11.5Q460-297 460-280t-11.5 28.5Q437-240 420-240t-28.5-11.5Zm140 0Q520-263 520-280t11.5-28.5Q543-320 560-320t28.5 11.5Q600-297 600-280t-11.5 28.5Q577-240 560-240t-28.5-11.5ZM200-200v-160 160Z";

/** @param {boolean|null} installed @param {string} mode @param {import("../../../shared/core/i18n/language").TranslationClient} labels */
function tapStatus(installed, mode, labels) {
    const key =
        installed === null
            ? "tapStatusUnknown"
            : installed === false
              ? "tapNotInstalled"
              : mode === "disabled"
                ? "tapDisabled"
                : mode === "mixin"
                  ? "tapRestricted"
                  : "tapEnabled";
    return {
        label: labels[key](),
        enabled: installed === true && mode !== "disabled",
        locked: installed === true && mode === "mixin"
    };
}

/** @param {Pick<import("./general-page-types").PageInputs,"defineComponent"|"getLanguage"> & {Hint:import("vue").Component,EscCapture:import("vue").Component}} inputs */
function createTapViews({ defineComponent, EscCapture, Hint, getLanguage }) {
    const TapStatusIcon = defineComponent(
        defineOptions({
            computed: {
                status() {
                    return tapStatus(this.installed, this.mode, getLanguage());
                },
                routerOffPath() {
                    return ROUTER_OFF;
                }
            },
            components: { Hint },
            props: { installed: { default: null }, mode: { default: "mixin" } }
        }),
        renderTapStatusIcon
    );

    const TapManagementView = defineComponent(
        defineOptions({
            computed: {
                labels() {
                    return getLanguage();
                },
                status() {
                    return tapStatus(this.installed, this.mode, this.labels);
                },
                modeChoices() {
                    return TAP_MODES.map((mode, index) => ({
                        mode,
                        label: [this.labels.enable(), this.labels.tapMixinOnly(), this.labels.tapDisable()][index]
                    }));
                },
                modeDescription() {
                    const labels = this.labels;
                    return (
                        [labels.tapEnabledDescribe(), labels.tapMixinDescribe(), labels.tapDisabledDescribe()][
                            TAP_MODES.indexOf(this.mode)
                        ] || labels.tapMixinDescribe()
                    );
                },
                yamlExample() {
                    return "mixin:\n  dns:\n    enable: true\n    listen: :53\n    nameserver: [1.1.1.1]";
                },
                scriptExample() {
                    return 'module.exports.parse = ({ content }) => ({\n  ...content,\n  "cfw-tap": true,\n  dns: { ...content.dns, enable: true, listen: ":53" }\n})';
                }
            },
            methods: {
                close() {
                    if (!this.busy) this.$emit("close");
                },
                /** @param {string} mode */
                selectMode(mode) {
                    if (!this.busy && mode !== this.mode) this.$emit("change-mode", mode);
                },
                /** @param {boolean} value */
                changeMulticast(value) {
                    if (!this.busy) this.$emit("change-multicast", value);
                },
                /** @param {number} index */
                runAction(index) {
                    if (!this.busy) this.$emit("action", index);
                }
            },
            emits: ["close", "change-mode", "change-multicast", "action"],
            components: { EscCapture, TapStatusIcon },
            props: { mode: { default: "mixin" }, installed: { default: null }, busy: Boolean, allowMulticast: Boolean }
        }),
        renderTapManagementView
    );
    return { TapStatusIcon, TapManagementView };
}

module.exports = { createTapViews, tapStatus };
