// @ts-check
"use strict";

const { h, toDisplayString } = require("vue");

const { defineComponent, defineOptions } = require("../component");

/** @param {Pick<import("../component-dependencies").ComponentDependencies,"Vuex"|"schedule"|"cancel">} dependencies */
function createToast({ Vuex, schedule = setTimeout, cancel = clearTimeout }) {
    const options = defineOptions({
        components: {},
        name: "ToastView",

        data() {
            return {
                isShow: false,
                content: "",
                hint: "",
                timeoutID: /** @type {ReturnType<typeof setTimeout>|null} */ (null)
            };
        },
        beforeUnmount() {
            if (this.timeoutID) cancel(this.timeoutID);
        },
        computed: {
            ...Vuex.mapGetters(["theme"])
        },
        methods: {
            /** @param {{content:string,hint?:string,timeout?:number}} options */
            show({ content, hint, timeout = 3000 }) {
                if (!content) return;
                this.isShow = true;
                this.content = content;
                this.hint = hint || "";
                if (this.timeoutID) cancel(this.timeoutID);
                this.timeoutID = schedule(() => {
                    this.isShow = false;
                }, timeout);
            }
        }
    });

    return defineComponent(options, function renderToast() {
        const viewModel = this;
        if (!viewModel.isShow) return null;
        return h(
            "div",
            {
                class: "fixed bottom-6 left-1/2 -translate-x-1/2 z-50 max-w-[350px] bg-black text-white rounded-2xl font-normal px-4 py-2 shadow-xl fade"
            },
            [
                h("div", { class: "text-base" }, [toDisplayString(viewModel.content)]),
                " ",
                viewModel.hint ? h("div", { class: "text-xs" }, [toDisplayString(viewModel.hint)]) : null
            ]
        );
    });
}

module.exports = { createToast };
