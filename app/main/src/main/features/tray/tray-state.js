// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { DEFAULT_CORE_TYPE, normalizeCoreType } = require("../../../shared/core/clash-core/core-selection");
const { supportsScriptMode } = require("../../../shared/core/clash-core/core-capabilities");
const { languageIndex } = require("../../../shared/core/i18n/language");
const { TrayOperationPolicy } = require("./proxy-operation-progress");
const MODE_IDS = ["global", "rule", "direct", "script"];
/** @typedef {import('./proxy-operation-progress').ProgressMenu} ProgressMenu */
/** @typedef {import('./proxy-operation-progress').OperationSnapshot} OperationSnapshot */
/** @typedef {{state:TrayState,isLinux:()=>boolean,getLocalizedMenu:()=>ProgressMenu|null|undefined,getMenus?:()=>Array<ProgressMenu|null>,refreshMenu:()=>void}} TrayProjectionDependencies */
/** @typedef {TrayProjectionDependencies & {ipcMain:import('../../core/native/authorized-ipc').MainIpcTransport,showMainWindow:()=>void,proxyProgress?:Pick<import('./proxy-operation-progress').TrayProxyProgress,'update'|'refresh'>}} TrayStateDependencies */

/** Owns the last confirmed renderer state used by native tray menus. */
class TrayState {
    constructor() {
        this.systemProxyChecked = false;
        this.tunModeChecked = false;
        this.mixinChecked = false;
        this.isReady = false;
        this.menuMode = "";
        this.menuStyle = 0;
        this.isShowDelayIcon = false;
        this.language = 0;
        /** @type {"clash"|"mihomo"} */
        this.coreType = DEFAULT_CORE_TYPE;
        this.proxyBusy = false;
        this.selectionRevision = 0;
        this.proxyOperation = "";
        /** @type {unknown} */
        this.proxyTarget = null;
    }
    /** @param {unknown} status */
    setReady(status) {
        if (this.isReady && status === 1) this.selectionRevision++;
        this.isReady = status !== 1;
    }
    /** @param {unknown} mode */
    setMode(mode) {
        if (
            typeof mode !== "string" ||
            !MODE_IDS.includes(mode) ||
            (mode === "script" && !supportsScriptMode(this.coreType))
        )
            return false;
        this.menuMode = mode;
        return true;
    }
    /** @param {unknown} type */
    setCoreType(type) {
        const next = normalizeCoreType(type);
        if (this.coreType !== next) this.selectionRevision++;
        this.coreType = next;
        if (!supportsScriptMode(this.coreType) && this.menuMode === "script") this.menuMode = "rule";
    }
    /** @param {unknown} style */
    setStyle(style) {
        this.menuStyle = style === 0 ? 1 : style === 1 ? 0 : 2;
    }
    /** @param {unknown} value */
    setLanguage(value) {
        this.language = languageIndex(value);
    }
    /** @param {"system"|"tun"|"mixin"} kind @param {boolean} checked */
    setChecked(kind, checked) {
        if (kind === "system") this.systemProxyChecked = checked;
        else if (kind === "tun") this.tunModeChecked = checked;
        else this.mixinChecked = checked;
    }
}

/** Applies confirmed state and current core capabilities to existing native menus. */
class TrayStateProjection {
    /** @param {TrayProjectionDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
        this.policy = new TrayOperationPolicy(dependencies.state);
    }
    readiness() {
        const { isLinux, getLocalizedMenu, refreshMenu } = this.dependencies;
        if (!isLinux()) return;
        const menu = getLocalizedMenu();
        for (const id of ["system-proxy", "mixin", "tun", ...MODE_IDS.map((mode) => `mode-${mode}`)]) {
            const item = menu?.getMenuItemById(id);
            if (item) item.enabled = this.policy.enabled() && this.policy.supported(id);
        }
        refreshMenu();
    }
    /** @param {string} id @param {boolean} checked */
    checked(id, checked) {
        if (!this.dependencies.isLinux()) return;
        const item = this.dependencies.getLocalizedMenu()?.getMenuItemById(id);
        if (item) item.checked = checked;
        this.dependencies.refreshMenu();
    }
    coreType() {
        const { getMenus, getLocalizedMenu, refreshMenu } = this.dependencies;
        for (const menu of getMenus ? getMenus() : [getLocalizedMenu()]) {
            for (const mode of MODE_IDS) {
                const id = `mode-${mode}`,
                    item = menu?.getMenuItemById(id);
                if (!item) continue;
                item.visible = this.policy.supported(id);
                item.enabled = this.policy.enabled() && this.policy.supported(id);
                item.checked = this.policy.checked(id);
            }
        }
        refreshMenu();
    }
}

/** Adapts validated renderer observations to their state and projection owners. */
class TrayStateController {
    /** @param {TrayStateDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
        this.projection = new TrayStateProjection(dependencies);
    }
    /** @param {unknown} status */
    coreStatus(status) {
        this.dependencies.state.setReady(status);
        this.projection.readiness();
        this.dependencies.proxyProgress?.refresh();
    }
    /** @param {unknown} mode */
    mode(mode) {
        if (!this.dependencies.state.setMode(mode)) return;
        this.projection.checked(`mode-${mode}`, true);
        this.dependencies.proxyProgress?.refresh();
    }
    /** @param {unknown} language */
    language(language) {
        this.dependencies.state.setLanguage(language);
        this.dependencies.refreshMenu();
    }
    /** @param {unknown} type */
    coreType(type) {
        this.dependencies.state.setCoreType(type);
        this.projection.coreType();
    }
    /** @param {"system"|"tun"|"mixin"} kind @param {unknown} value */
    checked(kind, value) {
        if (typeof value !== "boolean") return;
        this.dependencies.state.setChecked(kind, value);
        if (kind === "system") this.dependencies.proxyProgress?.refresh();
        else this.projection.checked(kind, value);
    }
    bind() {
        const { ipcMain, state, proxyProgress, showMainWindow } = this.dependencies;
        ipcMain.on(IPC_CHANNELS.CLASH_CORE_STATUS_CHANGE, (_event, status) => this.coreStatus(status));
        ipcMain.on(IPC_CHANNELS.PROXY_OPERATION_STATE, (_event, snapshot) => {
            if (snapshot && typeof snapshot === "object" && "busy" in snapshot && typeof snapshot.busy === "boolean")
                proxyProgress?.update(/** @type {OperationSnapshot} */ (snapshot));
        });
        ipcMain.handle(IPC_CHANNELS.TRAY_PROXIES_STYLE, (_event, style) => state.setStyle(style));
        ipcMain.handle(IPC_CHANNELS.TRAY_PROXIES_ICON, (_event, visible) => {
            if (typeof visible === "boolean") state.isShowDelayIcon = visible;
        });
        ipcMain.on(IPC_CHANNELS.MODE_CHANGED, (_event, mode) => this.mode(mode));
        ipcMain.handle(IPC_CHANNELS.CFW_LANGUAGE, (_event, language) => this.language(language));
        ipcMain.on(IPC_CHANNELS.CORE_TYPE_CHANGED, (_event, type) => this.coreType(type));
        ipcMain.on(IPC_CHANNELS.SYSTEM_PROXY_CHANGED, (_event, checked) => this.checked("system", checked));
        ipcMain.on(IPC_CHANNELS.MIXIN_CHANGED, (_event, checked) => this.checked("mixin", checked));
        ipcMain.on(IPC_CHANNELS.TUN_CHANGED, (_event, checked) => this.checked("tun", checked));
        ipcMain.on(IPC_CHANNELS.ENHANCED_TRAY_CLICK, showMainWindow);
        return this;
    }
}
function createTrayState() {
    return new TrayState();
}
/** @param {TrayStateDependencies} dependencies */
function registerTrayStateIpc(dependencies) {
    return new TrayStateController(dependencies).bind();
}
module.exports = { TrayState, TrayStateProjection, TrayStateController, createTrayState, registerTrayStateIpc };
