// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const {
    supportsScriptMode,
    selectableGroup,
    selectableMember,
    canPinGroup
} = require("../../../shared/core/clash-core/core-capabilities");
const { proxyMenuEntries } = require("./proxy-operation-progress");
const { TrayMenuLabels, buildMoreItems } = require("./tray-menu-items");

/** @typedef {import('./tray-menu-items').TrayMenuState} TrayMenuState */
/** @typedef {import('./tray-menu-items').TrayTemplateItem} TrayTemplateItem */
/** @typedef {import('./tray-menu-items').TrayMenuActions} TrayMenuActions */
/** @typedef {{type?:string,all?:string[],now?:string,alive?:boolean,fixed?:string,hidden?:boolean}} ProxyDescription */
/**
 * @typedef {{getProxies:()=>Promise<{data?:{proxies?:Record<string,ProxyDescription>}}>,
 * getProxyProviders:(options:{timeout:number})=>Promise<{data?:{providers?:Record<string,{proxies?:{name:string,
 * alive?:boolean}[]}>}}>,selectProxy:(group:string,node:string)=>Promise<{status:number}>,
 * unpinProxy:(group:string)=>Promise<{status:number}>,closeConnections:()=>unknown}} TrayClashApi
 */
/**
 * @typedef {{state:TrayMenuState,isLinux:()=>boolean,clashApi:TrayClashApi,
 * nativeImage:{createFromPath:(path:string)=>{resize:(size:{width:number,height:number})=>unknown}},
 * path:{join:(...parts:string[])=>string},staticRoot:string,localize?:(english:string,chinese:string)=>string,
 * actions:TrayMenuActions}} ContextMenuDependencies
 */
/** @typedef {{health:Map<string,boolean|undefined>,items:TrayTemplateItem[],proxies:Record<string,ProxyDescription>}} MenuHealth */

/** Owns popup generations, cached images and asynchronous proxy decorations. */
class TrayContextMenuBuilder {
    /** @type {Map<string,Promise<void>>} */
    #selections = new Map();
    /** @param {ContextMenuDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
        this.labels = new TrayMenuLabels(
            () => dependencies.state.language ?? (dependencies.localize?.("en", "cn") === "cn" ? 0 : 1)
        );
        this.onlineIcon = this.statusIcon("online");
        this.offlineIcon = this.statusIcon("offline");
        this.menuSequence = 0;
    }
    /** @param {string} status */
    statusIcon(status) {
        const { nativeImage, path, staticRoot } = this.dependencies;
        return nativeImage
            .createFromPath(path.join(staticRoot, "imgs", `tray-proxy-${status}.png`))
            .resize({ width: 8, height: 8 });
    }
    async build() {
        const { state, isLinux, actions, clashApi } = this.dependencies;
        const text = this.labels.text.bind(this.labels);
        const menuId = ++this.menuSequence;
        /** @type {TrayTemplateItem[]} */
        let proxyGroups = [];
        if (!isLinux() && state.menuStyle !== 2) {
            try {
                proxyGroups = await this.loadProxyGroups(menuId);
            } catch (_error) {
                /* Proxy availability must not hide application controls. */
            }
        }
        const proxySection =
            [
                [{ label: text("proxyGroups"), enabled: false }, ...proxyGroups],
                [{ label: text("proxyGroups"), submenu: proxyGroups }],
                []
            ][state.menuStyle || 0] || [];
        return [
            { label: text("trayDashboard"), click: actions.showDashboard },
            {
                label: text("runTrayScript"),
                visible: !isLinux(),
                click: actions.runTrayScript
            },
            { type: "separator" },
            ...this.checkbox("traySystemProxy", "system-proxy", state.systemProxyChecked, !isLinux()),
            ...this.checkbox("TUNmode", "tun", state.tunModeChecked),
            ...this.checkbox("mixin", "mixin", state.mixinChecked),
            { type: "separator" },
            { label: text("trayProxyMode"), id: "mode", enabled: false },
            ...this.modeItem("global"),
            ...this.modeItem("rule"),
            ...this.modeItem("direct"),
            ...this.modeItem("script"),
            { type: "separator" },
            ...proxySection,
            { type: "separator" },
            { label: text("connections"), id: "connection", enabled: false },
            {
                label: text("closeAll"),
                enabled: state.isReady,
                click: () => clashApi.closeConnections()
            },
            { type: "separator" },
            {
                label: text("trayMore"),
                submenu: buildMoreItems(text, actions)
            },
            { type: "separator" },
            { label: text("quit"), click: actions.requestQuit }
        ];
    }
    /** @param {string} key @param {string} id @param {boolean|undefined} checked @param {boolean} visible */
    checkbox(key, id, checked, visible = true) {
        const { state, actions } = this.dependencies;
        return proxyMenuEntries({
            state,
            actions,
            operation: id === "system-proxy" ? "system" : id,
            item: {
                label: this.labels.text(key),
                type: "checkbox",
                id,
                checked,
                enabled: state.isReady,
                visible
            }
        });
    }
    /** @param {string} mode */
    modeItem(mode) {
        const { state, actions } = this.dependencies;
        return proxyMenuEntries({
            state,
            actions,
            operation: "mode",
            item: {
                label: this.labels.text(mode),
                type: "radio",
                id: `mode-${mode}`,
                enabled: state.isReady,
                checked: state.menuMode === mode,
                visible: mode !== "script" || supportsScriptMode(state.coreType)
            }
        });
    }
    /** @param {number} menuId @returns {Promise<TrayTemplateItem[]>} */
    async loadProxyGroups(menuId) {
        const { state, clashApi } = this.dependencies;
        const selectionRevision = state.selectionRevision;
        const proxyRequest = clashApi.getProxies();
        /** @type {MenuHealth} */
        const decoration = { health: new Map(), items: [], proxies: {} };
        // Health decorates the current menu without delaying selectable proxy groups.
        if (state.isShowDelayIcon)
            void this.updateHealth(decoration).catch(() => {
                // An offline provider leaves the available per-proxy health unchanged.
            });
        const response = await proxyRequest;
        const proxies = (decoration.proxies = response.data?.proxies || {});
        const ranks = new Map((proxies.GLOBAL?.all || []).map((name, index) => [name, index]));
        return Object.entries(proxies)
            .filter(([, proxy]) => selectableGroup(state.coreType, proxy))
            .sort(([left], [right]) => (ranks.get(left) ?? -1) - (ranks.get(right) ?? -1))
            .map(([name, proxy], groupIndex) => {
                const automatic = canPinGroup(state.coreType, proxy);
                const submenu = (proxy.all || [])
                    .filter((member) => selectableMember(name, member))
                    .map((proxyName, proxyIndex) => {
                        /** @type {TrayTemplateItem} */
                        const item = {
                            id: `tray-proxy-${menuId}-${groupIndex}-${proxyIndex}`,
                            label: proxyName,
                            type: "radio",
                            checked: proxyName === (automatic ? proxy.fixed : proxy.now),
                            enabled: state.isReady && !state.proxyBusy,
                            icon: this.healthIcon(decoration, proxyName),
                            click: () =>
                                selectionRevision === state.selectionRevision && this.selectProxy(name, proxyName)
                        };
                        decoration.items.push(item);
                        return item;
                    });
                if (automatic)
                    submenu.unshift({
                        id: `tray-proxy-${menuId}-${groupIndex}-auto`,
                        label: this.labels.text("proxyAutomatic"),
                        type: "radio",
                        checked: !proxy.fixed,
                        enabled: state.isReady && !state.proxyBusy,
                        click: () => selectionRevision === state.selectionRevision && this.selectProxy(name, null)
                    });
                return { label: name, submenu };
            });
    }
    /** @param {MenuHealth} decoration */
    async updateHealth(decoration) {
        const response = await this.dependencies.clashApi.getProxyProviders({ timeout: 1500 });
        for (const provider of Object.values(response.data?.providers || {})) {
            for (const proxy of provider.proxies || []) decoration.health.set(proxy.name, proxy.alive);
        }
        for (const item of decoration.items) item.icon = this.healthIcon(decoration, item.label || "");
        this.dependencies.actions.updateProxyIcons?.(decoration.items.map(({ id, icon }) => ({ id, icon })));
    }
    /** @param {MenuHealth} decoration @param {string} name */
    healthIcon(decoration, name) {
        if (!this.dependencies.state.isShowDelayIcon) return null;
        const alive = decoration.health.has(name) ? decoration.health.get(name) : decoration.proxies[name]?.alive;
        return alive === true ? this.onlineIcon : alive === false ? this.offlineIcon : null;
    }
    /** @param {string} groupName @param {string|null} proxyName */
    async selectProxy(groupName, proxyName) {
        const { state, clashApi, actions } = this.dependencies;
        const revision = state.selectionRevision;
        const current = () => state.isReady && !state.proxyBusy && revision === state.selectionRevision;
        if (!current() || !selectableMember(groupName, proxyName)) return;
        // A second menu can open before the previous choice has reached Core.
        const select = async () => {
            if (!current()) return;
            const response =
                proxyName === null
                    ? await clashApi.unpinProxy(groupName)
                    : await clashApi.selectProxy(groupName, proxyName);
            if (response.status !== 204 || !current()) return;
            actions.sendRenderer(IPC_CHANNELS.PERSIST_SELECTED_PROXY, groupName, proxyName);
            actions.sendRenderer(IPC_CHANNELS.BREAK_CONNECTIONS, groupName);
        };
        const previous = this.#selections.get(groupName);
        const request = previous ? previous.then(select, select) : select();
        this.#selections.set(groupName, request);
        try {
            await request;
        } catch (_error) {
            // Retain the existing choice when the core did not confirm selection.
        } finally {
            if (this.#selections.get(groupName) === request) this.#selections.delete(groupName);
        }
    }
}

/** @param {ContextMenuDependencies} dependencies */
function createContextMenuBuilder(dependencies) {
    const builder = new TrayContextMenuBuilder(dependencies);
    return builder.build.bind(builder);
}

module.exports = { TrayContextMenuBuilder, createContextMenuBuilder };
