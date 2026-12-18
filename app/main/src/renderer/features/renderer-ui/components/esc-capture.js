// @ts-check
"use strict";

const { h } = require("vue");

const { defineComponent, defineOptions } = require("../component");

function createEscCapture() {
    const options = defineOptions({
        emits: ["esc"],
        name: "EscCapture",
        methods: {
            /** @param {KeyboardEvent} event */
            handleKeyDown(event) {
                const key = String(event.key || "").toLowerCase();
                const isCloseShortcut = (event.metaKey || event.ctrlKey) && (event.keyCode === 87 || key === "w");
                const isEscape = event.keyCode === 27 || key === "escape";
                if (!isCloseShortcut && !isEscape) return;

                // Keep the dashboard-level Escape/Ctrl-W handler from closing the
                // BrowserWindow after the active overlay handles the same event.
                if (event.preventDefault) event.preventDefault();
                if (event.stopPropagation) event.stopPropagation();
                this.$emit("esc");
            }
        },
        mounted() {
            if (this.$el.focus) this.$el.focus();
        }
    });

    return defineComponent(
        options,
        function renderEscCapture() {
            const viewModel = this;
            return h(
                "div",
                {
                    class: "no-esc",
                    tabindex: "0",
                    onKeydown: viewModel.handleKeyDown
                },
                [viewModel.$slots.default?.()]
            );
        },
        "3ccabdf6"
    );
}

module.exports = { createEscCapture };
