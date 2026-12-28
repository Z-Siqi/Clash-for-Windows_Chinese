// @ts-check
"use strict";

const { HomeShortcutController } = require("./shortcut-controller");
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { supportsScriptMode } = require("../../../shared/core/clash-core/core-capabilities");

/** @typedef {import("./shortcut-controller").ShortcutAction} ShortcutAction */
/**
 * @typedef {object} ShortcutHome
 * @property {string} serviceOperation
 * @property {{proxyCore?: string, [key: string]: unknown}} settings
 * @property {Record<string, ShortcutAction>} shortcuts
 * @property {(patch: {obj: Record<string, string | undefined>}) => Promise<unknown>} [patchSettings]
 * @property {boolean} isSystemProxyOn
 * @property {boolean} isTunEnable
 * @property {boolean} isMixinEnable
 * @property {(enabled: boolean) => Promise<unknown>} requestSystemProxy
 * @property {(feature: "mixin" | "tun", enabled: boolean) => Promise<boolean>} requestProfileToggle
 * @property {(mode: string) => Promise<unknown>} requestRoutingMode
 * @property {() => unknown} runTrayScript
 * @property {(shortcut: string | undefined, previous: string | undefined, callback: ShortcutAction, action: string) => Promise<boolean>} rebindShortcut
 */
/**
 * @typedef {object} ShortcutAdapterDependencies
 * @property {{ipcRenderer: Pick<import("../../../shared/core/ipc/contracts").RendererIpc, "invoke">}} electron
 * @property {(options: {type: "warning", message: string}) => Promise<unknown>} showMessageBox
 * @property {() => {shortcutUnavailable: () => string}} getLanguage
 */

/** @param {ShortcutHome} home @param {ShortcutAdapterDependencies} dependencies */
function createHomeShortcuts(home, { electron, showMessageBox, getLanguage }) {
    return new HomeShortcutController({
        state: {
            read: (action) => (typeof home.settings[action] === "string" ? home.settings[action] : undefined),
            busy: () => !!home.serviceOperation,
            handler: (action, callback) => {
                if (callback) home.shortcuts[action] = callback;
                else delete home.shortcuts[action];
            },
            restore: async (action, shortcut) => {
                if (home.patchSettings) await home.patchSettings({ obj: { [action]: shortcut } });
                else home.settings[action] = shortcut;
            }
        },
        registration: {
            bind: async (action, shortcut) => {
                const result = await electron.ipcRenderer.invoke(
                    IPC_CHANNELS.GLOBAL_SHORTCUT,
                    "bind",
                    action,
                    shortcut
                );
                if (!result || typeof result !== "object" || !("success" in result))
                    throw new Error("Shortcut registration failed");
                return {
                    success: result.success === true,
                    shortcut: "shortcut" in result && typeof result.shortcut === "string" ? result.shortcut : undefined
                };
            }
        },
        warn: () => showMessageBox({ type: "warning", message: getLanguage().shortcutUnavailable() })
    });
}

/** @typedef {(this: ShortcutHome, value?: string, previous?: string) => Promise<boolean>} ShortcutWatcher */
/** @param {{ipcRenderer: ShortcutAdapterDependencies["electron"]["ipcRenderer"]}} electron @param {(title: string, body: string) => unknown} notify @param {()=>{tunSwitchOff:()=>string}} getLanguage */
function createShortcutWatchOptions(electron, notify, getLanguage) {
    /** @type {Record<string, ShortcutWatcher>} */
    const watches = {};
    const actions = [
        "shortcutSystemProxy",
        "shortcutTun",
        "shortcutMixin",
        "shortcutGlobalMode",
        "shortcutRuleMode",
        "shortcutDirectMode",
        "shortcutScriptMode",
        "shortcutRunTrayScript",
        "shortcutShowHideDashboard"
    ];
    for (const action of actions) {
        watches[`settings.${action}`] = function (value, previous) {
            const supported = action !== "shortcutScriptMode" || supportsScriptMode(this.settings.proxyCore);
            const callback = async () => {
                if (action === "shortcutSystemProxy") return this.requestSystemProxy(!this.isSystemProxyOn);
                if (action === "shortcutTun" || action === "shortcutMixin") {
                    const tun = action === "shortcutTun";
                    const enabled = !(tun ? this.isTunEnable : this.isMixinEnable);
                    if (await this.requestProfileToggle(tun ? "tun" : "mixin", enabled))
                        notify(
                            "Shortcut",
                            tun && !enabled
                                ? getLanguage().tunSwitchOff()
                                : `${tun ? "TUN Mode" : "Mixin"}: ${enabled ? "On" : "Off"}`
                        );
                    return;
                }
                if (action === "shortcutRunTrayScript") return this.runTrayScript();
                if (action === "shortcutShowHideDashboard")
                    return electron.ipcRenderer.invoke(IPC_CHANNELS.WINDOW_CONTROL, "show-or-hide");
                return this.requestRoutingMode(action.replace("shortcut", "").replace("Mode", "").toLowerCase());
            };
            return this.rebindShortcut(supported ? value : "", previous, callback, action);
        };
    }
    return watches;
}

module.exports = { createHomeShortcuts, createShortcutWatchOptions };
