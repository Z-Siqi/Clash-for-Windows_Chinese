// @ts-check
"use strict";

const { HomeDesktopSession } = require("./desktop-session");

/** @typedef {import("./desktop-session").DesktopSessionDependencies} DesktopDependencies */
/**
 * @typedef {object} DesktopHome
 * @property {boolean} stopping
 * @property {string} serviceOperation
 * @property {boolean} isMixinEnable
 * @property {boolean} isTunEnable
 * @property {{lightweightMode?: boolean}} settings
 * @property {boolean} isLocalMode
 * @property {Array<{path: string}>} menuItemsWithOrder
 * @property {number} menuKeyboardClickTimes
 * @property {Record<string, () => Promise<unknown>>} shortcuts
 * @property {{replace: (route: {path: string}) => Promise<unknown>}} $router
 * @property {(value: {shouldUseDarkTheme: boolean}) => void} setShouldUseDarkTheme
 * @property {(value: {isShow: boolean}) => void} setIsWindowShow
 * @property {(value: {isSuspend: boolean}) => void} setIsAppSuspend
 * @property {(name?: string) => Promise<unknown>} breakConnections
 * @property {() => Promise<unknown>} persistSelectedProxy
 * @property {() => Promise<unknown>} quit
 * @property {DesktopDependencies["actions"]["proxy"]} requestSystemProxy
 * @property {DesktopDependencies["actions"]["toggle"]} requestProfileToggle
 * @property {DesktopDependencies["actions"]["mode"]} requestRoutingMode
 * @property {() => unknown} runTrayScript
 * @property {(value: {index: number}) => Promise<unknown>} changeProfileIndex
 * @property {() => Promise<unknown>} refreshProfile
 * @property {() => Promise<unknown>} detectInterfaceName
 * @property {() => Promise<unknown>} setSSIDOptions
 */
/**
 * @typedef {object} DesktopAdapterDependencies
 * @property {DesktopDependencies["events"]} events
 * @property {{ipcRenderer: DesktopDependencies["ipc"]}} electron
 * @property {{debounce: DesktopDependencies["debounce"]}} lodash
 * @property {{put: (key: string, value: boolean) => unknown}} cache
 * @property {{IS_LIGHTWEIGHT_MODE_CLOSE: string}} keys
 * @property {(request: {url: string}) => ReturnType<DesktopDependencies["download"]>} downloadProfile
 * @property {(title: string, message?: string) => unknown} notify
 * @property {() => {profileDownloaded: () => string}} getLanguage
 * @property {{info: (message: string) => void, error: (message: string) => void}} logger
 */

/** @param {DesktopHome} home @param {DesktopAdapterDependencies} dependencies */
function createHomeDesktopSession(
    home,
    { events, electron, lodash, cache, keys, downloadProfile, notify, getLanguage, logger }
) {
    return new HomeDesktopSession({
        events,
        ipc: electron.ipcRenderer,
        state: {
            read: () => ({
                stopping: !!home.stopping,
                serviceBusy: !!home.serviceOperation,
                mixin: home.isMixinEnable,
                tun: home.isTunEnable,
                lightweight: !!home.settings?.lightweightMode,
                local: home.isLocalMode,
                menuItems: home.menuItemsWithOrder
            }),
            theme: (shouldUseDarkTheme) => home.setShouldUseDarkTheme({ shouldUseDarkTheme }),
            visible: (isShow) => home.setIsWindowShow({ isShow }),
            suspended: (isSuspend) => home.setIsAppSuspend({ isSuspend }),
            lightweightClosed: () => {
                cache.put(keys.IS_LIGHTWEIGHT_MODE_CLOSE, true);
            },
            navigated: () => {
                home.menuKeyboardClickTimes++;
            }
        },
        actions: {
            shortcut: async (name) => {
                if (home.shortcuts[name]) await home.shortcuts[name]();
            },
            breakConnections: (name) => home.breakConnections(name),
            persistProxy: () => home.persistSelectedProxy(),
            quit: () => home.quit(),
            proxy: (enabled, requestId) => home.requestSystemProxy(enabled, requestId),
            toggle: (feature, enabled, requestId) => home.requestProfileToggle(feature, enabled, requestId),
            script: () => home.runTrayScript(),
            mode: (mode, requestId) => home.requestRoutingMode(mode, requestId),
            selectProfile: (index) => home.changeProfileIndex({ index }),
            refresh: () => home.refreshProfile(),
            detectInterface: () => home.detectInterfaceName(),
            ssid: () => home.setSSIDOptions()
        },
        view: {
            navigate: (path) => home.$router.replace({ path }),
            downloaded: (result) => {
                notify("Profile", result.success ? getLanguage().profileDownloaded() : result.message);
            }
        },
        download: (url) => downloadProfile({ url }),
        debounce: (handler, milliseconds) => lodash.debounce(handler, milliseconds),
        report: (event) => {
            if (event === "wlan-failed") logger.error("Failed to listen for network changes");
            else logger.info(event === "online" ? "network online" : "wireless network changed");
        }
    });
}

module.exports = { createHomeDesktopSession };
