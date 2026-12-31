// @ts-check
"use strict";

const { h } = require("vue");

const { defineComponent, defineOptions } = require("../component");
const { dialogRoot, handleDialogKey } = require("../../../core/ui/dialog-focus");

function createEscCapture() {
    const options = defineOptions({
        emits: ["esc"],
        name: "EscCapture",
        methods: {
            /** @param {KeyboardEvent} event */
            handleKeyDown(event) {
                handleDialogKey(event, () => this.$emit("esc"));
            }
        }
    });

    return defineComponent(
        options,
        function renderEscCapture() {
            const viewModel = this;
            return h(
                "div",
                {
                    ...dialogRoot,
                    onKeydown: viewModel.handleKeyDown
                },
                [viewModel.$slots.default?.()]
            );
        },
        "3ccabdf6"
    );
}

module.exports = { createEscCapture };
