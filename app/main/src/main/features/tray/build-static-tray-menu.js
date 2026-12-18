// @ts-check
"use strict";

const { supportsScriptMode } = require("../../../shared/core/clash-core/core-capabilities");
const { proxyMenuEntries } = require("./proxy-operation-progress");
const { createTranslator, languageIndex } = require("../../../shared/core/i18n/language");

/** @typedef {{isReady?:boolean,proxyBusy?:boolean,proxyOperation?:string,proxyTarget?:unknown,menuMode?:string,menuStyle?:number,isShowDelayIcon?:boolean,language?:number|string,coreType?:string,tunModeChecked?:boolean,mixinChecked?:boolean,systemProxyChecked?:boolean}} TrayMenuState */
/** @typedef {{id?:string,label?:string,type?:string,enabled?:boolean,visible?:boolean,checked?:boolean,icon?:unknown,click?:(item?:{checked?:boolean})=>unknown,submenu?:TrayTemplateItem[]}} TrayTemplateItem */
/**
 * @typedef {{showDashboard:()=>unknown,sendRenderer:(channel:string,...args:unknown[])=>unknown,
 * requestProxyOperation:(operation:string,target:unknown)=>unknown,toggleDevTools:()=>unknown,
 * moveToNearestMonitor:()=>unknown,restart:()=>unknown,forceQuit:()=>unknown,requestQuit:()=>unknown,
 * runTrayScript?:()=>unknown,updateProxyIcons?:(items:{id?:string,icon?:unknown}[])=>unknown,
 * getProxyProgressIcon?:()=>unknown}} TrayMenuActions
 */
/** @typedef {{Menu:{buildFromTemplate:(items:TrayTemplateItem[])=>unknown},locale:string,state:TrayMenuState,actions:TrayMenuActions}} StaticTrayDependencies */

/** Resolves native tray copy from the same catalog as renderer copy. */
class TrayMenuLabels {
    /** @param {()=>number|string|undefined} getLanguage */
    constructor(getLanguage) {
        this.getLanguage = getLanguage;
    }
    /** @param {string} key */
    text(key) {
        return String(createTranslator(languageIndex(this.getLanguage())).t(key));
    }
}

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
            { label: text("trayMore"), submenu: this.moreItems() },
            { type: "separator" },
            { label: text("quit"), click: actions.requestQuit }
        ]);
    }
    moreItems() {
        const { actions } = this.dependencies;
        return [
            { label: this.labels.text("trayDevTools"), click: actions.toggleDevTools },
            { label: this.labels.text("trayMoveMonitor"), click: actions.moveToNearestMonitor },
            { label: this.labels.text("restart"), click: actions.restart },
            { label: this.labels.text("forceQuit"), click: actions.forceQuit }
        ];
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

module.exports = { TrayMenuLabels, StaticTrayMenu, buildStaticTrayMenu };
