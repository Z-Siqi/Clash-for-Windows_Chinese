// @ts-check
"use strict";

const { supportsScriptMode } = require("../../../shared/core/clash-core/core-capabilities");
const { proxyMenuEntries } = require("./proxy-operation-progress");
const { TrayMenuLabels, buildMoreItems } = require("./tray-menu-items");

/** @typedef {import('./tray-menu-items').TrayMenuState} TrayMenuState */
/** @typedef {import('./tray-menu-items').TrayTemplateItem} TrayTemplateItem */
/** @typedef {import('./tray-menu-items').TrayMenuActions} TrayMenuActions */
/** @typedef {{Menu:{buildFromTemplate:(items:TrayTemplateItem[])=>unknown},locale:string,state:TrayMenuState,actions:TrayMenuActions}} StaticTrayDependencies */

/** Owns the static Linux menu policy, including core-specific capabilities. */
class StaticTrayMenu {
    /** @param {StaticTrayDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
        this.labels = new TrayMenuLabels(() => (dependencies.locale === "cn" ? 0 : 1));
    }
    build() {
        const { Menu, state, actions } = this.dependencies;
        const text = this.labels.text.bind(this.labels);
        return Menu.buildFromTemplate([
            { label: text("trayDashboard"), click: actions.showDashboard },
            { type: "separator" },
            ...this.checkbox("TUNmode", "tun", state.tunModeChecked),
            ...this.checkbox("mixin", "mixin", state.mixinChecked),
            { type: "separator" },
            { label: text("trayProxyMode"), id: "mode", enabled: false },
            ...this.modeItem("global", false, false),
            ...this.modeItem("rule", state.isReady, state.menuMode === "rule"),
            ...this.modeItem("direct", false, false),
            ...this.modeItem("script", false, false, supportsScriptMode(state.coreType)),
            { type: "separator" },
            { label: text("trayMore"), submenu: buildMoreItems(text, actions) },
            { type: "separator" },
            { label: text("quit"), click: actions.requestQuit }
        ]);
    }
    /** @param {string} labelKey @param {string} id @param {boolean|undefined} checked */
    checkbox(labelKey, id, checked) {
        const { state, actions } = this.dependencies;
        return proxyMenuEntries({
            state,
            actions,
            operation: id,
            item: {
                label: this.labels.text(labelKey),
                type: "checkbox",
                id,
                checked
            }
        });
    }
    /** @param {string} mode @param {boolean|undefined} enabled @param {boolean} checked @param {boolean} visible */
    modeItem(mode, enabled, checked, visible = true) {
        const { state, actions } = this.dependencies;
        return proxyMenuEntries({
            state,
            actions,
            operation: "mode",
            item: {
                label: this.labels.text(mode),
                type: "radio",
                id: `mode-${mode}`,
                enabled,
                checked,
                visible
            }
        });
    }
}

/** @param {StaticTrayDependencies} dependencies */
function buildStaticTrayMenu(dependencies) {
    return new StaticTrayMenu(dependencies).build();
}

module.exports = { StaticTrayMenu, buildStaticTrayMenu };
