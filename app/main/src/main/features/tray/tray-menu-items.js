// @ts-check
"use strict";

const { createTranslator, languageIndex } = require("../../../shared/core/i18n/language");

/** @typedef {{isReady?:boolean,proxyBusy?:boolean,selectionRevision?:number,proxyOperation?:string,proxyTarget?:unknown,menuMode?:string,menuStyle?:number,isShowDelayIcon?:boolean,language?:number|string,coreType?:string,tunModeChecked?:boolean,mixinChecked?:boolean,systemProxyChecked?:boolean}} TrayMenuState */
/** @typedef {{id?:string,label?:string,type?:string,enabled?:boolean,visible?:boolean,checked?:boolean,icon?:unknown,click?:(item?:{checked?:boolean})=>unknown,submenu?:TrayTemplateItem[]}} TrayTemplateItem */
/**
 * @typedef {{showDashboard:()=>unknown,sendRenderer:(channel:string,...args:unknown[])=>unknown,
 * requestProxyOperation:(operation:string,target:unknown)=>unknown,toggleDevTools:()=>unknown,
 * moveToNearestMonitor:()=>unknown,restart:()=>unknown,forceQuit:()=>unknown,requestQuit:()=>unknown,
 * runTrayScript?:()=>unknown,updateProxyIcons?:(items:{id?:string,icon?:unknown}[])=>unknown,
 * getProxyProgressIcon?:()=>unknown}} TrayMenuActions
 */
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

/** @param {(key:string)=>string} text @param {TrayMenuActions} actions */
function buildMoreItems(text, actions) {
    return [
        { label: text("trayDevTools"), click: actions.toggleDevTools },
        { label: text("trayMoveMonitor"), click: actions.moveToNearestMonitor },
        { label: text("restart"), click: actions.restart },
        { label: text("forceQuit"), click: actions.forceQuit }
    ];
}
module.exports = { TrayMenuLabels, buildMoreItems };
