// @ts-check
"use strict";

const { HomeDesktopObservers } = require("./desktop-observers");

/** @typedef {import("./desktop-observers").DesktopObserverDependencies} ObserverDependencies */
/**
 * @typedef {object} DesktopObservedHome
 * @property {number} controllerPort
 * @property {string} secret
 * @property {import("./desktop-observers").DesktopObservedSettings} settings
 * @property {Array<{path: string}>} menuItems
 * @property {string} mode
 * @property {string[]} failedProfileTimes
 * @property {(payload: {path: string}) => void} setCurrentRoutePath
 * @property {(payload: {items: Array<{path: string}>}) => void} setMenuItems
 * @property {() => void} publishProxyOperation
 * @property {() => void} updateTrayIcon
 * @property {() => unknown} resetSystemProxySettings
 * @property {(shortcut?: string) => unknown} rebindScriptModeShortcut
 * @property {(mode: string) => unknown} switchMode
 */
/**
 * @typedef {object} DesktopObserverAdapterDependencies
 * @property {{ipcRenderer: ObserverDependencies["ipc"]}} electron
 * @property {ObserverDependencies["scheduler"]} scheduler
 * @property {ObserverDependencies["yaml"]} yaml
 * @property {ObserverDependencies["systemProxyStatus"]} systemProxyStatus
 * @property {{get: (key: string) => unknown, put: (key: string, value: string) => unknown}} cache
 * @property {{AD_IMAGES: string}} keys
 */

/** @param {DesktopObservedHome} home @param {DesktopObserverAdapterDependencies} dependencies */
function createHomeDesktopObservers(home, { electron, scheduler, yaml, systemProxyStatus, cache, keys }) {
    return new HomeDesktopObservers({
        state: {
            read: () => ({
                controller: home.controllerPort,
                secret: home.secret,
                settings: home.settings,
                menuItems: home.menuItems,
                mode: home.mode
            }),
            route: (path) => home.setCurrentRoutePath({ path }),
            clearUpdateFailures: () => {
                home.failedProfileTimes = [];
            },
            menu: (items) => home.setMenuItems({ items })
        },
        actions: {
            publishOperation: () => home.publishProxyOperation(),
            tray: () => home.updateTrayIcon(),
            proxyReset: () => home.resetSystemProxySettings(),
            rebindScript: (shortcut) => home.rebindScriptModeShortcut(shortcut),
            mode: (mode) => home.switchMode(mode),
            clearAds: () => {
                if (cache.get(keys.AD_IMAGES) !== "") cache.put(keys.AD_IMAGES, "");
            }
        },
        view: {
            font: (family) => {
                document.body.style.fontFamily = family;
            }
        },
        scheduler,
        ipc: electron.ipcRenderer,
        yaml,
        systemProxyStatus
    });
}

/** @typedef {(this: DesktopObservedHome, value?: unknown) => unknown} DesktopWatcher */
/** @param {(home: DesktopObservedHome) => HomeDesktopObservers} owner */
function createDesktopWatchOptions(owner) {
    const bindings = /** @type {const} */ ({
        proxyBusy: "busyChanged",
        controllerPort: "controllerChanged",
        secret: "controllerChanged",
        $route: "routeChanged",
        isWindowShow: "visibilityChanged",
        status: "statusChanged",
        "settings.hideTrayIcon": "trayVisibilityChanged",
        "settings.trayProxiesStyle": "trayStyleChanged",
        "settings.showTrayProxyDelayIndicator": "trayIndicatorChanged",
        "settings.useModeIcons": "trayChanged",
        "settings.proxyCore": "coreChanged",
        "settings.iconDefault": "trayChanged",
        "settings.iconSystemProxy": "trayChanged",
        fontFamily: "fontChanged",
        "settings.systemProxyTypeIndex": "proxyChanged",
        "settings.pacContentText": "proxyChanged",
        "settings.bypassText": "proxyChanged",
        "settings.specifyHttpProxyProtocol": "proxyChanged",
        "settings.staticSystemProxyHost": "proxyChanged",
        "settings.enableDHCPServer": "dhcpChanged",
        "settings.disableLoadingAdsLink": "adsChanged",
        "settings.unsafeURLsText": "certificateChanged",
        "settings.unsafeURLOriginsText": "certificateChanged",
        "settings.allowHttpExternalLinks": "certificateChanged"
    });
    const immediate = new Set([
        "proxyBusy",
        "controllerPort",
        "isWindowShow",
        "status",
        "fontFamily",
        "settings.hideTrayIcon",
        "settings.trayProxiesStyle",
        "settings.showTrayProxyDelayIndicator",
        "settings.disableLoadingAdsLink",
        "settings.unsafeURLsText",
        "settings.unsafeURLOriginsText",
        "settings.allowHttpExternalLinks"
    ]);
    /** @type {Record<string, DesktopWatcher | {immediate: true, handler: DesktopWatcher}>} */
    const watches = {};
    for (const key of /** @type {Array<keyof typeof bindings>} */ (Object.keys(bindings))) {
        /** @type {DesktopWatcher} */
        const handler = function (value) {
            return owner(this)[bindings[key]](value);
        };
        watches[key] = immediate.has(key) ? { immediate: true, handler } : handler;
    }
    return watches;
}

module.exports = { createHomeDesktopObservers, createDesktopWatchOptions };
