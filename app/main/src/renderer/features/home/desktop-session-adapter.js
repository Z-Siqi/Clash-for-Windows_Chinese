// @ts-check
"use strict";

const { HomeDesktopSession } = require("./desktop-session");
const { downloadFailure } = require("../../../shared/core/network/profile-download-failure");

/** @typedef {import("./desktop-session").DesktopSessionDependencies} DesktopDependencies */
/**
 * @typedef {object} DesktopHome
 * @property {boolean} stopping
 * @property {string} serviceOperation
 * @property {boolean} isMixinEnable
 * @property {boolean} isTunEnable
 * @property {{lightweightMode?: boolean, systemProxyTypeIndex?: number}} settings
 * @property {boolean} proxyBusy
 * @property {boolean} isSystemProxyOn
 * @property {unknown} tun2socks
 * @property {boolean} isLocalMode
 * @property {Array<{path: string}>} menuItemsWithOrder
 * @property {number} menuKeyboardClickTimes
 * @property {{pageContent?:HTMLElement}} [$refs]
 * @property {Record<string, () => Promise<unknown>>} shortcuts
 * @property {{replace: (route: {path: string}) => Promise<unknown>}} $router
 * @property {(value: {shouldUseDarkTheme: boolean}) => void} setShouldUseDarkTheme
 * @property {(value: {isShow: boolean}) => void} setIsWindowShow
 * @property {(value: {isSuspend: boolean}) => void} setIsAppSuspend
 * @property {(name?: string) => Promise<unknown>} breakConnections
 * @property {(group?:string, node?:string) => Promise<unknown>} persistSelectedProxy
 * @property {() => Promise<unknown>} quit
 * @property {DesktopDependencies["actions"]["proxy"]} requestSystemProxy
 * @property {DesktopDependencies["actions"]["toggle"]} requestProfileToggle
 * @property {DesktopDependencies["actions"]["mode"]} requestRoutingMode
 * @property {() => unknown} runTrayScript
 * @property {string} profilesPath
 * @property {DesktopDependencies["actions"]["checkDownload"]} [checkDownload]
 * @property {{files?:Array<{time:string,url?:unknown}>}} profiles
 * @property {number} [coreRunRevision]
 * @property {number} [profileApplyRevision]
 * @property {object} [clashApi]
 * @property {import("../../../shared/core/network/profile-refresh-state").ProfileActivation|null} [profileActivation]
 * @property {(options?:{candidate:import("../../../shared/core/network/profile-refresh-state").ProfileCandidate}) => Promise<unknown>} refreshProfile
 * @property {() => Promise<unknown>} detectInterfaceName
 * @property {() => Promise<unknown>} setSSIDOptions
 */
/**
 * @typedef {object} DesktopAdapterDependencies
 * @property {DesktopDependencies["events"]} events
 * @property {() => boolean} isWindows
 * @property {() => boolean} hasDnsChange
 * @property {{ipcRenderer: DesktopDependencies["ipc"]}} electron
 * @property {{debounce: DesktopDependencies["debounce"]}} lodash
 * @property {{put: (key: string, value: boolean) => unknown}} cache
 * @property {{IS_LIGHTWEIGHT_MODE_CLOSE: string}} keys
 * @property {(request: {url: string}) => ReturnType<DesktopDependencies["download"]>} downloadProfile
 * @property {(title: string, message?: string) => unknown} notify
 * @property {() => import("../../../shared/core/network/profile-download-failure").DownloadLabels & {profileDownloaded: () => string,profileDownloadIncomplete:()=>string,profileDownloadDeferred:()=>string}} getLanguage
 * @property {{info: (message: string) => void, error: (message: string) => void}} logger
 */

/** @param {DesktopHome} home @param {DesktopAdapterDependencies} dependencies
 * @param {() => Promise<unknown>} [refreshOnline] */
function createHomeDesktopSession(
    home,
    { events, electron, lodash, cache, keys, downloadProfile, notify, getLanguage, logger, isWindows, hasDnsChange },
    refreshOnline = () => home.refreshProfile()
) {
    return new HomeDesktopSession({
        events,
        ipc: electron.ipcRenderer,
        state: {
            read: () => ({
                stopping: !!home.stopping,
                serviceBusy: !!home.serviceOperation,
                folder: home.profilesPath,
                files: home.profiles?.files,
                api: home.clashApi,
                coreRevision: home.coreRunRevision,
                applyRevision: home.profileApplyRevision,
                mixin: home.isMixinEnable,
                tun: home.isTunEnable,
                get lightweight() {
                    return (
                        !!home.settings?.lightweightMode &&
                        !home.proxyBusy &&
                        !home.tun2socks &&
                        !hasDnsChange() &&
                        !(isWindows() && home.isSystemProxyOn && home.settings.systemProxyTypeIndex === 1)
                    );
                },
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
            persistProxy: (group, node) => home.persistSelectedProxy(group, node),
            quit: () => home.quit(),
            proxy: (enabled, requestId) => home.requestSystemProxy(enabled, requestId),
            toggle: (feature, enabled, requestId) => home.requestProfileToggle(feature, enabled, requestId),
            script: () => home.runTrayScript(),
            mode: (mode, requestId) => home.requestRoutingMode(mode, requestId),
            refresh: (candidate) => (candidate ? home.refreshProfile({ candidate }) : refreshOnline()),
            checkDownload: (failure) => home.checkDownload?.(failure),
            detectInterface: () => home.detectInterfaceName(),
            ssid: () => home.setSSIDOptions()
        },
        view: {
            navigate: async (path) => {
                await home.$router.replace({ path });
                const content = home.$refs?.pageContent;
                if (content && !home.stopping && !content.ownerDocument.activeElement?.closest(".no-esc"))
                    content.focus({ preventScroll: true });
            },
            downloaded: (result, status) => {
                const labels = getLanguage();
                if (!result.success) return notify("Profile", downloadFailure(labels, result).message);
                if (status === "applied") return notify("Profile", labels.profileDownloaded());
                if (status === "replaced") return notify("Profile", labels.profileDownloadIncomplete());
                const message =
                    status === "deferred" ? labels.profileDownloadDeferred() : labels.profileDownloadIncomplete();
                const prior = home.profileActivation;
                const directory = home.profilesPath,
                    coreRevision = home.coreRunRevision;
                if (
                    status === "unknown" ||
                    !prior ||
                    prior.directory !== directory ||
                    prior.coreRevision !== coreRevision
                )
                    home.profileActivation = { phase: "unknown", directory, coreRevision, message };
                else if (!prior.message?.includes(message))
                    home.profileActivation = { ...prior, message: [message, prior.message].filter(Boolean).join("\n") };
                notify("Profile", message);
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
