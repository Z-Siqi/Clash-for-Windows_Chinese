// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { supportsScriptMode } = require("../../../shared/core/clash-core/core-capabilities");
const IDS = ["system-proxy", "tun", "mixin", "mode-global", "mode-rule", "mode-direct", "mode-script"];
/** @type {Record<string,string>} */
const CHANNELS = {
    system: IPC_CHANNELS.SYSTEM_PROXY_CHANGED,
    tun: IPC_CHANNELS.TUN_CHANGED,
    mixin: IPC_CHANNELS.MIXIN_CHANGED,
    mode: IPC_CHANNELS.MODE_CHANGED
};
/** @typedef {import('./tray-menu-items').TrayMenuState} TrayMenuState */
/** @typedef {import('./tray-menu-items').TrayTemplateItem & {id:string}} ProxyTemplate */
/** @typedef {{requestProxyOperation:(operation:string,target:unknown)=>unknown,getProxyProgressIcon?:()=>unknown}} ProxyActions */
/** @typedef {{busy:boolean,operation?:string,target?:unknown,requestId?:number|null}} OperationSnapshot */
/** @typedef {{id?:string,enabled?:boolean,visible?:boolean,checked?:boolean,icon?:unknown,submenu?:{items:ProgressItem[]}}} ProgressItem */
/** @typedef {{items?:ProgressItem[],getMenuItemById:(id:string)=>ProgressItem|undefined}} ProgressMenu */
/** @typedef {ReturnType<typeof setInterval>|number} ProgressTimer */
/**
 * @typedef {{state:TrayMenuState,nativeImage:{createFromBitmap:(pixels:Buffer,size:{width:number,
 * height:number})=>unknown},sendRenderer:(channel:string,...args:unknown[])=>unknown,
 * getMenus:()=>Array<ProgressMenu|null>,refreshMenu:()=>void,repeat?:(callback:()=>void,
 * delay:number)=>ProgressTimer,cancel?:(timer:ProgressTimer)=>void}} TrayProgressDependencies
 */

/** One policy determines pending identity, capability and checked-state presentation. */
class TrayOperationPolicy {
    /** @param {TrayMenuState} state */
    constructor(state) {
        this.state = state;
    }
    pendingId() {
        return this.state.proxyOperation === "system"
            ? "system-proxy"
            : this.state.proxyOperation === "mode"
              ? `mode-${this.state.proxyTarget}`
              : this.state.proxyOperation;
    }
    enabled() {
        return Boolean(this.state.isReady && !this.state.proxyBusy);
    }
    /** @param {string} id */
    supported(id) {
        return id !== "mode-script" || supportsScriptMode(this.state.coreType);
    }
    /** @param {string} id */
    checked(id) {
        if (id === "system-proxy") return this.state.systemProxyChecked;
        if (id === "tun") return this.state.tunModeChecked;
        if (id === "mixin") return this.state.mixinChecked;
        return this.state.menuMode === id.slice(5);
    }
    /** @param {ProxyTemplate} item @param {string} operation @param {ProxyActions} actions */
    entries(item, operation, actions) {
        const pending = this.state.proxyBusy && this.pendingId() === item.id;
        return [
            {
                ...item,
                enabled: this.enabled(),
                visible: item.visible !== false && !pending,
                click: (/** @type {{checked?:boolean}|undefined} */ nativeItem) => {
                    if (!this.enabled()) return false;
                    return actions.requestProxyOperation(
                        operation,
                        operation === "mode" ? item.id.slice(5) : nativeItem?.checked
                    );
                }
            },
            {
                id: `${item.id}-pending`,
                label: item.label,
                type: "normal",
                enabled: false,
                visible: item.visible !== false && Boolean(pending),
                icon: actions.getProxyProgressIcon?.()
            }
        ];
    }
}

/** Owns main-process request reservations and their progress animation lifetime. */
class TrayProxyProgress {
    /** @param {TrayProgressDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
        this.policy = new TrayOperationPolicy(dependencies.state);
        this.repeat = dependencies.repeat || setInterval;
        this.cancel = dependencies.cancel || clearInterval;
        /** @type {ProgressTimer|null} */
        this.timer = null;
        this.frame = 0;
        this.requestSequence = 0;
        /** @type {number|null} */
        this.reservedRequest = null;
        /** @type {unknown[]} */
        this.icons = [];
        /** @type {boolean|undefined} */
        this.choicesEnabled = undefined;
        this.closed = false;
        this.update = this.update.bind(this);
        this.request = this.request.bind(this);
        this.refresh = this.refresh.bind(this);
        this.getIcon = this.getIcon.bind(this);
    }
    getIcon() {
        if (!this.icons[this.frame]) {
            const pixels = Buffer.alloc(16 * 16 * 4);
            for (let row = 0; row < 16; row++)
                for (let column = 0; column < 16; column++) {
                    const dx = column - 7.5,
                        dy = row - 7.5,
                        distance = Math.hypot(dx, dy);
                    if (distance < 4.4 || distance > 6.2) continue;
                    const angle = (Math.atan2(dy, dx) / (2 * Math.PI) + 2 - this.frame / 12) % 1,
                        index = (row * 16 + column) * 4;
                    pixels[index] = pixels[index + 1] = pixels[index + 2] = 128;
                    pixels[index + 3] = Math.round(255 * (0.15 + 0.85 * angle));
                }
            this.icons[this.frame] = this.dependencies.nativeImage.createFromBitmap(pixels, { width: 16, height: 16 });
        }
        return this.icons[this.frame];
    }
    /** @param {ProgressItem[]} items @param {boolean} enabled */
    updateChoices(items, enabled) {
        for (const item of items) {
            if (item.id?.startsWith("tray-proxy-")) item.enabled = enabled;
            if (item.submenu?.items) this.updateChoices(item.submenu.items, enabled);
        }
    }
    refresh() {
        if (this.closed) return;
        const enabled = this.policy.enabled(),
            pending = this.dependencies.state.proxyBusy ? this.policy.pendingId() : "";
        for (const menu of this.dependencies.getMenus()) {
            if (!menu) continue;
            if (this.choicesEnabled !== enabled) this.updateChoices(menu.items || [], enabled);
            for (const id of IDS) {
                const item = menu.getMenuItemById(id),
                    progress = menu.getMenuItemById(`${id}-pending`);
                if (!item) continue;
                const supported = this.policy.supported(id);
                item.enabled = enabled && supported;
                item.visible = supported && id !== pending;
                item.checked = this.policy.checked(id);
                if (progress) {
                    progress.visible = supported && id === pending;
                    progress.icon = this.getIcon();
                }
            }
        }
        this.choicesEnabled = enabled;
        this.dependencies.refreshMenu();
    }
    /** @param {OperationSnapshot} snapshot */
    apply(snapshot) {
        const state = this.dependencies.state;
        // A profile change can begin and end while a tray selection is in flight.
        if (snapshot.busy && !state.proxyBusy) state.selectionRevision = (state.selectionRevision || 0) + 1;
        state.proxyBusy = snapshot.busy;
        state.proxyOperation = typeof snapshot.operation === "string" ? snapshot.operation : "";
        state.proxyTarget = snapshot.target;
        if (state.proxyBusy && this.timer === null) {
            this.timer = this.repeat(() => {
                if (this.closed) return;
                this.frame = (this.frame + 1) % 12;
                this.refresh();
            }, 80);
            if (typeof this.timer === "object") this.timer.unref?.();
        } else if (!state.proxyBusy && this.timer !== null) {
            this.cancel(this.timer);
            this.timer = null;
        }
        this.refresh();
    }
    /** @param {OperationSnapshot|null|undefined} snapshot */
    update(snapshot) {
        if (this.closed || !snapshot || typeof snapshot.busy !== "boolean") return;
        // Only this click's renderer acknowledgement may release its reservation.
        if (this.reservedRequest !== null && snapshot.requestId !== this.reservedRequest) return;
        this.reservedRequest = null;
        this.apply(snapshot);
    }
    /** @param {string} operation @param {unknown} target */
    request(operation, target) {
        if (this.closed || !this.policy.enabled() || !CHANNELS[operation]) return false;
        // Reserve before IPC to close the rapid-click window.
        this.apply({ busy: true, operation, target });
        this.reservedRequest = ++this.requestSequence;
        try {
            this.dependencies.sendRenderer(CHANNELS[operation], target, this.reservedRequest);
        } catch (_error) {
            this.reservedRequest = null;
            this.apply({ busy: false, operation: "", target: null });
            return false;
        }
        return true;
    }
    dispose() {
        if (this.closed) return;
        this.closed = true;
        if (this.timer !== null) this.cancel(this.timer);
        this.timer = null;
        this.reservedRequest = null;
    }
}

/** @param {{state:TrayMenuState,item:ProxyTemplate,operation:string,actions:ProxyActions}} dependencies */
function proxyMenuEntries({ state, item, operation, actions }) {
    return new TrayOperationPolicy(state).entries(item, operation, actions);
}
/** @param {TrayProgressDependencies} dependencies */
function createTrayProxyProgress(dependencies) {
    return new TrayProxyProgress(dependencies);
}
module.exports = { TrayOperationPolicy, TrayProxyProgress, proxyMenuEntries, createTrayProxyProgress };
