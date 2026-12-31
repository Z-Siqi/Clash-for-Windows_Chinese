// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { shouldCloseWindowForShortcut } = require("./window-shortcut-policy");
const { bindMenuShortcuts } = require("./menu-shortcuts");

/** @typedef {import("./event-subscriptions").HomeIpcListener} DesktopListener */
/** @typedef {import("./profile-update-controller").ProfileDownloadResult} DownloadResult */
/** @typedef {import("../../../shared/core/network/profile-refresh-state").ProfileCandidate} Candidate */
/**
 * @typedef {object} DesktopSessionDependencies
 * @property {import("./event-subscriptions").HomeEventSubscriptions} events
 * @property {Pick<import("../../../shared/core/ipc/contracts").RendererIpc, "invoke" | "send">} ipc
 * @property {{read: () => {stopping: boolean, serviceBusy: boolean, mixin: boolean, tun: boolean,
 * folder:string, coreRevision?:number, applyRevision?:number, api?:object, files?:Array<{time:string,url?:unknown}>,
 * lightweight: boolean, local: boolean, menuItems: Array<{path: string}>}, theme: (value: boolean) =>
 * void, visible: (value: boolean) => void, suspended: (value: boolean) => void, lightweightClosed: () =>
 * void, navigated: () => void}} state
 * @property {{shortcut: (name: string) => Promise<unknown>, breakConnections: (name?: string) =>
 * Promise<unknown>, persistProxy: (group?:string,node?:string) => Promise<unknown>, quit: () => Promise<unknown>, proxy: (enabled:
 * boolean, requestId?: number) => Promise<unknown>, toggle: (feature: "mixin" | "tun", enabled: boolean,
 * requestId?: number) => Promise<unknown>, script: () => unknown, mode: (mode: string, requestId?: number)
 * => Promise<unknown>,checkDownload?:(failure:DownloadResult)=>Promise<void>|undefined, refresh: (candidate?: Candidate) =>
 * Promise<unknown>, detectInterface: () => Promise<unknown>, ssid: () => Promise<unknown>}} actions
 * @property {{navigate: (path: string) => Promise<unknown>, downloaded: (result: DownloadResult, status?:"applied"|"deferred"|"incomplete"|"unknown"|"replaced") => void}} view
 * @property {(url: string) => Promise<import("./profile-update-controller").ProfileDownloadResult>} download
 * @property {(handler: DesktopListener, milliseconds: number) => DesktopListener} debounce
 * @property {(event: "online" | "wlan" | "wlan-failed") => void} report
 */

class HomeDesktopSession {
    #importRevision = 0;
    /** @param {DesktopSessionDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
        this.closed = false;
        this.bound = false;
        this.networkBound = false;
        this.shortcutsBound = false;
    }
    alive() {
        return !this.closed && !this.dependencies.state.read().stopping;
    }
    bind() {
        if (!this.alive() || this.bound) return;
        this.bound = true;
        const { events, ipc, state, actions, view } = this.dependencies;
        events.on(IPC_CHANNELS.NATIVE_THEME_UPDATED, (_event, dark) => state.theme(dark === true));
        events.on(IPC_CHANNELS.SHORTCUT_PRESSED, (_event, shortcut) => {
            if (typeof shortcut === "string") return actions.shortcut(shortcut);
        });
        ipc.send(IPC_CHANNELS.CLASH_CORE_STATUS_CHANGE, 0);
        events.on(IPC_CHANNELS.BREAK_CONNECTIONS, (_event, name) =>
            actions.breakConnections(typeof name === "string" ? name : undefined)
        );
        events.on(IPC_CHANNELS.PERSIST_SELECTED_PROXY, (_event, group, node) => {
            if (group === undefined && node === undefined) return actions.persistProxy();
            // Null represents the tray's explicit "resume automatic selection".
            if (typeof group === "string" && group && node === null) return actions.persistProxy(group, "");
            if (typeof group === "string" && group && typeof node === "string" && node)
                return actions.persistProxy(group, node);
        });
        events.on(IPC_CHANNELS.APP_EXIT, () => actions.quit());
        events.on(IPC_CHANNELS.POWER_EVENT, (_event, name) => state.suspended(name === "suspend"));
        events.on(IPC_CHANNELS.SYSTEM_PROXY_CHANGED, (_event, enabled, requestId) => {
            if (typeof enabled === "boolean")
                return actions.proxy(enabled, typeof requestId === "number" ? requestId : undefined);
        });
        for (const feature of /** @type {const} */ (["mixin", "tun"])) {
            const channel = feature === "mixin" ? IPC_CHANNELS.MIXIN_CHANGED : IPC_CHANNELS.TUN_CHANGED;
            ipc.send(channel, state.read()[feature]);
            events.on(channel, (_event, enabled, requestId) => {
                if (typeof enabled === "boolean")
                    return actions.toggle(feature, enabled, typeof requestId === "number" ? requestId : undefined);
            });
        }
        events.on(IPC_CHANNELS.RUN_TRAY_SCRIPT, () => actions.script());
        events.on(IPC_CHANNELS.MODE_CHANGED, (_event, mode, requestId) => {
            if (typeof mode === "string")
                return actions.mode(mode, typeof requestId === "number" ? requestId : undefined);
        });
        events.on(IPC_CHANNELS.APP_OPEN, (_event, args) => this.open(args));
        events.on(IPC_CHANNELS.MENU_ITEM_CHANGE, (_event, item) => {
            if (!state.read().serviceBusy && typeof item === "string") return view.navigate(`/home/${item}`);
        });
        events.on(IPC_CHANNELS.WINDOW_EVENT, (_event, name) => {
            if (name === "show" || name === "hide") state.visible(name === "show");
            else if (name === "close" && state.read().lightweight && !state.read().local) {
                state.lightweightClosed();
                ipc.send(IPC_CHANNELS.CLEANUP_DONE, "lightweight");
            }
        });
        ipc.send(IPC_CHANNELS.APPLICATION_READY);
    }
    /** @param {unknown} args */
    async open(args) {
        if (!this.alive() || !Array.isArray(args)) return;
        const argumentsList = args.filter((argument) => typeof argument === "string");
        const install = argumentsList
            .map((argument) => /clash:\/\/install-config\/?\?url=(.+?)(?=$|&)/.exec(argument))
            .find(Boolean);
        const { actions, view, download, state } = this.dependencies;
        if (install) {
            const url = decodeURIComponent(install[1].trim());
            if (/^https?:\/\//.test(url)) {
                const revision = ++this.#importRevision;
                const { folder, coreRevision, api, applyRevision } = state.read();
                const current = () => {
                    const now = state.read();
                    return (
                        this.alive() &&
                        revision === this.#importRevision &&
                        now.folder === folder &&
                        now.api === api &&
                        now.coreRevision === coreRevision
                    );
                };
                let result;
                try {
                    result = await download(url);
                } catch {
                    if (current()) view.downloaded({ success: false });
                    return;
                }
                if (current() && result.cancelled !== true) {
                    const { targetTime: time } = result;
                    const now = state.read();
                    if (!result.success) {
                        if (time) await actions.checkDownload?.(result);
                        if (current()) view.downloaded(result);
                    } else if (
                        !time ||
                        now.serviceBusy ||
                        now.applyRevision !== applyRevision ||
                        !now.files?.some((file) => file.time === time && file.url === url)
                    )
                        view.downloaded(result, "deferred");
                    else {
                        const { matchesDownload } = result;
                        await this.#applyImport(
                            { time, url, directory: folder, ...(matchesDownload ? { matchesDownload } : {}) },
                            result,
                            current
                        );
                    }
                }
            }
        }
        if (this.alive() && argumentsList.some((argument) => /clash:\/\/quit/.test(argument))) await actions.quit();
    }
    /** @param {Candidate} candidate @param {DownloadResult} download @param {()=>boolean} current */
    async #applyImport(candidate, download, current) {
        const { actions, state, view } = this.dependencies;
        // Home reserves the apply revision synchronously before its first await.
        let revision = state.read().applyRevision;
        let result;
        try {
            const request = actions.refresh(candidate);
            revision = state.read().applyRevision;
            result = await request;
        } catch {
            if (current() && revision === state.read().applyRevision) view.downloaded(download, "unknown");
            return;
        }
        if (!current() || revision !== state.read().applyRevision) return;
        if (result && typeof result === "object") {
            if (("superseded" in result && result.superseded) || ("cancelled" in result && result.cancelled)) return;
            if ("success" in result && result.success === true) return view.downloaded(download, "applied");
            if ("differentDownload" in result && result.differentDownload) return view.downloaded(download, "replaced");
        }
        view.downloaded(download, "incomplete");
    }
    network() {
        if (!this.alive() || this.networkBound) return;
        this.networkBound = true;
        const { events, actions, report, debounce, ipc, state } = this.dependencies;
        events.online(async () => {
            report("online");
            const { folder, api, coreRevision, applyRevision, serviceBusy } = state.read();
            if (serviceBusy || !this.alive()) return;
            await actions.detectInterface();
            const now = state.read();
            if (
                this.alive() &&
                !now.serviceBusy &&
                now.folder === folder &&
                now.api === api &&
                now.coreRevision === coreRevision &&
                now.applyRevision === applyRevision
            )
                await actions.refresh();
        });
        events.on(
            IPC_CHANNELS.WLAN_STATUS_CHANGED,
            debounce((_event, payload) => {
                const code = payload && typeof payload === "object" && "code" in payload ? payload.code : undefined;
                if (
                    [
                        "ssidDidChangeForWiFiInterfaceWithName",
                        "wlan_notification_acm_connection_complete",
                        "network_interfaces_changed"
                    ].includes(String(code))
                ) {
                    report("wlan");
                    return actions.ssid();
                }
            }, 200)
        );
        let usingOnlineFallback = false;
        events.on(IPC_CHANNELS.WLAN_STATUS_LISTEN_ERROR, () => {
            report("wlan-failed");
            if (!usingOnlineFallback) events.online(() => actions.ssid());
            usingOnlineFallback = true;
        });
        events.dispatch(() => ipc.invoke(IPC_CHANNELS.WLAN_STATUS_WANTED));
    }
    shortcuts() {
        if (!this.alive() || this.shortcutsBound) return;
        this.shortcutsBound = true;
        const { events, ipc, state, view } = this.dependencies;
        events.bind(["command+f12", "ctrl+f12"], () => {
            events.dispatch(() => ipc.invoke(IPC_CHANNELS.WEB_CONTENT, "toggleDevTools"));
            return false;
        });
        const close = (/** @type {unknown} */ event) => {
            if (!shouldCloseWindowForShortcut(event)) return undefined;
            events.dispatch(() => ipc.invoke(IPC_CHANNELS.WINDOW, "close"));
            return false;
        };
        events.bind(["command+w", "ctrl+w"], close);
        events.bind("esc", close, "keydown");
        bindMenuShortcuts({
            mousetrap: events,
            getMenuItems: () => (state.read().serviceBusy ? [] : state.read().menuItems),
            onNavigate: () => state.navigated(),
            navigate: (/** @type {string} */ path) =>
                view.navigate(path).catch(() => {
                    // Duplicate navigation leaves the selected dashboard page intact.
                })
        });
    }
    dispose() {
        this.closed = true;
        this.dependencies.events.close();
    }
}

module.exports = { HomeDesktopSession };
