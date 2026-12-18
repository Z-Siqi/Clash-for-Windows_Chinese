// @ts-check
"use strict";

const { HomeCoreRunController } = require("./core-run-controller");

/** @typedef {import("./core-run-controller").CoreProcess} CoreProcess */
/** @typedef {import("./core-run-controller").CoreTransport} CoreTransport */
/** @typedef {import("./core-run-controller").ConnectionState} ConnectionState */
/**
 * @typedef {object} HomeCoreHost
 * @property {string} serviceOperation
 * @property {boolean} isCoreRestarting
 * @property {number} profileApplyCount
 * @property {boolean} isResolvingMixedPortConflict
 * @property {string} proxyOperation
 * @property {boolean} isLaunching
 * @property {boolean} isInitializing
 * @property {number} coreRunRevision
 * @property {number} controllerPort
 * @property {number} profileApplyRevision
 * @property {boolean} stopping
 * @property {boolean} showError
 * @property {CoreProcess | null} clash
 * @property {number} clashMixedPort
 * @property {string} clashPath
 * @property {string} clashBinaryPath
 * @property {{proxyCore?: "clash" | "mihomo"}} settings
 * @property {{"log-level"?: import("../../../shared/core/ipc/contracts").CoreLogLevel}} confData
 * @property {boolean} isLocalMode
 * @property {boolean} portableMode
 * @property {boolean} devMode
 * @property {unknown} clashApi
 * @property {() => CoreTransport} createClashCoreRuntime
 * @property {() => Promise<unknown>} killClashCore
 * @property {() => Promise<unknown>} spawnClash
 * @property {() => Promise<boolean>} waitForCoreReady
 * @property {() => Promise<ConnectionState>} getClashStatus
 * @property {() => Promise<unknown>} [flushSettings]
 * @property {(payload: {isLaunching: boolean}) => void} setIsLaunching
 * @property {(payload: {status: ConnectionState}) => void} setClashStatus
 * @property {(payload: {isLocal: boolean}) => void} setIsLocalMode
 * @property {(payload: {path: string}) => void} setLogFilePath
 */
/**
 * @typedef {object} HomeCoreDependencies
 * @property {{get: (key: string) => unknown, put: (key: string, value: unknown) => unknown}} cache
 * @property {{IS_LIGHTWEIGHT_MODE_CLOSE: string, LAST_CLASH_PID: string}} keys
 * @property {{platform: string}} runtimeProcess
 * @property {() => {clashCoreFailedStartup: () => string}} getLanguage
 * @property {{CONNECTED: ConnectionState, DISCONNECTED: ConnectionState}} connectionStatus
 * @property {(milliseconds: number) => Promise<unknown>} sleep
 */

/** @param {HomeCoreHost} home @param {HomeCoreDependencies} dependencies */
function createHomeCoreRun(home, { cache, keys, runtimeProcess, getLanguage, connectionStatus, sleep }) {
    return new HomeCoreRunController({
        persistence: { flush: async () => home.flushSettings?.() },
        state: {
            read: () => ({
                generation: home.coreRunRevision || 0,
                controller: home.controllerPort || 0,
                applyRevision: home.profileApplyRevision || 0,
                stopping: !!home.stopping,
                initializing: !!home.isInitializing,
                launching: !!home.isLaunching,
                restarting: !!home.isCoreRestarting,
                serviceBusy: !!home.serviceOperation,
                applying: !!home.profileApplyCount,
                portRecovery: !!home.isResolvingMixedPortConflict,
                proxyOperation: home.proxyOperation || ""
            }),
            next: () => {
                home.coreRunRevision = (home.coreRunRevision || 0) + 1;
            },
            restarting: (value) => {
                home.isCoreRestarting = value;
            },
            launching: (isLaunching) => {
                home.setIsLaunching({ isLaunching });
            },
            status: (status) => {
                home.setClashStatus({ status });
            },
            resetError: () => {
                home.showError = false;
            },
            process: (processHandle) => {
                home.clash = processHandle;
                if (processHandle) cache.put(keys.LAST_CLASH_PID, processHandle.pid);
            },
            mixedPort: (port) => {
                home.clashMixedPort = port;
            },
            localFallback: () => {
                home.setIsLocalMode({ isLocal: true });
            },
            logFile: (file) => {
                home.setLogFilePath({ path: file });
            }
        },
        transport: { create: () => home.createClashCoreRuntime(), api: () => home.clashApi },
        configuration: {
            start: () => ({
                clashPath: home.clashPath,
                binaryPath: home.clashBinaryPath,
                coreType: home.settings.proxyCore,
                logLevel: home.confData["log-level"],
                isLocalMode: home.isLocalMode,
                portableMode: home.portableMode,
                devMode: home.devMode,
                lightweightMode: !!cache.get(keys.IS_LIGHTWEIGHT_MODE_CLOSE),
                clashApi: home.clashApi,
                startupErrorMessage: getLanguage().clashCoreFailedStartup()
            }),
            stop: () => ({
                processHandle: home.clash || null,
                lightweightMode: !!cache.get(keys.IS_LIGHTWEIGHT_MODE_CLOSE),
                platform: runtimeProcess.platform
            })
        },
        actions: {
            stop: () => home.killClashCore(),
            start: () => home.spawnClash(),
            ready: () => home.waitForCoreReady(),
            status: () => home.getClashStatus()
        },
        statuses: { connected: connectionStatus.CONNECTED, disconnected: connectionStatus.DISCONNECTED },
        time: { now: Date.now, sleep }
    });
}
module.exports = { createHomeCoreRun };
