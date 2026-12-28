// @ts-check
"use strict";

const { HomeProfileObservers } = require("./profile-observers");

/** @typedef {import("./profile-observers").ProfileObserverDependencies} ObserverDependencies */
/**
 * @typedef {object} ProfileObservedHome
 * @property {boolean} isInitializing
 * @property {boolean} isAppSuspend
 * @property {boolean} stopping
 * @property {number} controllerPort
 * @property {ObserverDependencies["connectedStatus"]} clashStatus
 * @property {boolean} isLaunching
 * @property {boolean} restoringAppliedProfileState
 * @property {boolean} isDetectingProfileInterface
 * @property {string} serviceOperation
 * @property {boolean} isMixinEnable
 * @property {boolean} isTunEnable
 * @property {{mixinType?: number, connMode?: boolean}} settings
 * @property {{index: number, files?: import("./profile-observers").ObservedProfile[]}} profiles
 * @property {Promise<boolean|void> | null} modeChangeTask
 * @property {boolean} applyingProfileMode
 * @property {number} profileApplyCount
 * @property {number} profileApplyRevision
 * @property {number} coreRunRevision
 * @property {import("../../../shared/core/network/profile-refresh-state").ProfileActivation|null} profileActivation
 * @property {string} profilesPath
 * @property {(options?:import("./profile-methods").ProfileRefreshOptions) => Promise<unknown>} refreshProfile
 * @property {() => Promise<unknown>} checkMixedPortConflict
 * @property {() => void} updateTrayIcon
 * @property {() => unknown} resetSystemProxySettings
 * @property {{closeConnections: () => Promise<unknown>}} clashApi
 * @property {(value: {time: string, patch:Record<string,unknown>,current:()=>boolean}) => Promise<unknown>} patchProfile
 * @property {(value: {isLaunching: boolean}) => void} setIsLaunching
 */
/**
 * @typedef {object} ProfileObserverAdapterDependencies
 * @property {{ipcRenderer: ObserverDependencies["ipc"]}} electron
 * @property {{info: (message: string) => void}} logger
 * @property {ObserverDependencies["connectedStatus"]} connectedStatus
 * @property {() => {connected: () => string, disconnected: () => string, error:()=>string, profileCleanupWarning:()=>string}} getLanguage
 * @property {(title:string,message:string,options:{silent:boolean})=>void} notify
 */

/** @param {Pick<ProfileObservedHome,"profileActivation"|"profilesPath"|"coreRunRevision">} home @param {string|undefined} time */
function canSavePreferences(home, time) {
    const status = home.profileActivation;
    return (
        !!time &&
        !!status &&
        status.runningTime === time &&
        status.directory === home.profilesPath &&
        status.coreRevision === home.coreRunRevision &&
        (status.phase === "applied" || status.phase === "failed")
    );
}

/** @param {ProfileObservedHome} home @param {ProfileObserverAdapterDependencies} dependencies
 * @param {ObserverDependencies["actions"]["ready"]} ready
 * @param {ObserverDependencies["actions"]["resumeStartup"]} resumeStartup */
function createHomeProfileObservers(
    home,
    { electron, logger, connectedStatus, getLanguage, notify },
    ready,
    resumeStartup
) {
    return new HomeProfileObservers({
        state: {
            read: () => ({
                initializing: home.isInitializing,
                suspended: home.isAppSuspend,
                stopping: home.stopping,
                connected: home.clashStatus === connectedStatus,
                controller: home.controllerPort,
                api: home.clashApi,
                launching: home.isLaunching,
                restoring: home.restoringAppliedProfileState,
                detecting: home.isDetectingProfileInterface,
                serviceBusy: !!home.serviceOperation,
                mixin: home.isMixinEnable,
                tun: home.isTunEnable,
                mixinType: home.settings?.mixinType,
                connMode: home.settings?.connMode,
                applying:
                    home.applyingProfileMode ||
                    !!home.profileApplyCount ||
                    !canSavePreferences(home, home.profiles?.files?.[home.profiles.index]?.time),
                directory: home.profilesPath,
                applyRevision: home.profileApplyRevision,
                coreRevision: home.coreRunRevision,
                profiles: home.profiles || { index: -1 }
            }),
            modeTask: (task) => {
                home.modeChangeTask = task;
            },
            launched: () => home.setIsLaunching({ isLaunching: false })
        },
        actions: {
            ready,
            resumeStartup,
            refresh: (options) => home.refreshProfile(options),
            recoverPort: () => home.checkMixedPortConflict(),
            tray: () => home.updateTrayIcon(),
            proxy: () => home.resetSystemProxySettings(),
            closeConnections: () => home.clashApi.closeConnections(),
            changeProfile: (_index, { time, mode }, current) => home.patchProfile({ time, patch: { mode }, current })
        },
        ipc: electron.ipcRenderer,
        connectedStatus,
        report: (event) => {
            if (event === "mode-cleanup") {
                const labels = getLanguage();
                try {
                    notify(labels.error(), labels.profileCleanupWarning(), { silent: false });
                } catch {
                    // Notification delivery cannot undo an accepted mode.
                }
            } else if (event === "connected" || event === "disconnected")
                logger.info(`clash status change to [${getLanguage()[event]()}]`);
            else logger.info(`${event} changed`);
        }
    });
}

module.exports = { createHomeProfileObservers, canSavePreferences };
