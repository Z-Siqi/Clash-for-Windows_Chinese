// @ts-check
"use strict";

const { h } = require("vue");

/** @param {{labels:ReturnType<typeof import("../../../shared/core/i18n/language").createTranslator>,Info:import("vue").Component,renderSwitch:(key:string)=>import("vue").VNode}} options */
function renderConnectionDisconnectSettings({ labels, Info, renderSwitch }) {
    /** @param {string} key @param {string} title @param {string} description */
    function row(key, title, description) {
        return h("div", { class: "item" }, [
            h("div", { class: "flex items-center" }, [
                h("div", [title]),
                h(Info, null, { default: () => [description] })
            ]),
            renderSwitch(key)
        ]);
    }
    return [
        row("connMode", labels.breakWhenModeChange(), labels.breakWhenModeChangeDescribe()),
        row("connProxyDisconnect", labels.breakWhenProxyDisabled(), labels.breakWhenProxyDisabledScopedDescribe())
    ];
}

module.exports = { renderConnectionDisconnectSettings };
