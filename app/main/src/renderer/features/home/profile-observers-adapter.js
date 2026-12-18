// @ts-check
"use strict";

const { HomeProfileObservers } = require("./profile-observers");

/** @typedef {import("./profile-observers").ProfileObserverDependencies} ObserverDependencies */
/**
 * @typedef {object} ProfileObservedHome
 * @property {boolean} isInitializing
 * @property {boolean} isLaunching
 * @property {boolean} restoringAppliedProfileState
 * @property {boolean} isDetectingProfileInterface
 * @property {string} serviceOperation
 * @property {boolean} isMixinEnable
 * @property {boolean} isTunEnable
 * @property {{mixinType?: number, connMode?: boolean}} settings
 * @property {{index: number, files?: import("./profile-observers").ObservedProfile[]}} profiles
 * @property {Promise<void> | null} modeChangeTask
 * @property {() => Promise<unknown>} refreshProfile
 * @property {() => Promise<unknown>} checkMixedPortConflict
 * @property {() => void} updateTrayIcon
 * @property {() => unknown} resetSystemProxySettings
 * @property {{closeConnections: () => Promise<unknown>}} clashApi
 * @property {(value: {index: number, profile: import("./profile-observers").ObservedProfile}) => Promise<unknown>} changeProfile
 * @property {(value: {isLaunching: boolean}) => void} setIsLaunching
 */
/**
 * @typedef {object} ProfileObserverAdapterDependencies
 * @property {{ipcRenderer: ObserverDependencies["ipc"]}} electron
 * @property {{info: (message: string) => void}} logger
 * @property {ObserverDependencies["connectedStatus"]} connectedStatus
 * @property {() => {connected: () => string, disconnected: () => string}} getLanguage
 */

/** @param {ProfileObservedHome} home @param {ProfileObserverAdapterDependencies} dependencies */
function createHomeProfileObservers(home, { electron, logger, connectedStatus, getLanguage }) {
    return new HomeProfileObservers({
        state: {
            read: () => ({
                initializing: home.isInitializing,
                launching: home.isLaunching,
                restoring: home.restoringAppliedProfileState,
                detecting: home.isDetectingProfileInterface,
                serviceBusy: !!home.serviceOperation,
                mixin: home.isMixinEnable,
                tun: home.isTunEnable,
                mixinType: home.settings?.mixinType,
                connMode: home.settings?.connMode,
                profiles: home.profiles || { index: -1 }
            }),
            modeTask: (task) => {
                home.modeChangeTask = task;
            },
            launched: () => home.setIsLaunching({ isLaunching: false })
        },
        actions: {
            refresh: () => home.refreshProfile(),
            recoverPort: () => home.checkMixedPortConflict(),
            tray: () => home.updateTrayIcon(),
            proxy: () => home.resetSystemProxySettings(),
            closeConnections: () => home.clashApi.closeConnections(),
            changeProfile: (index, profile) => home.changeProfile({ index, profile })
        },
        ipc: electron.ipcRenderer,
        connectedStatus,
        report: (event) => {
            if (event === "connected" || event === "disconnected")
                logger.info(`clash status change to [${getLanguage()[event]()}]`);
            else logger.info(`${event} changed`);
        }
    });
}

module.exports = { createHomeProfileObservers };
