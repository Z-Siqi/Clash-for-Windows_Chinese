// @ts-check
"use strict";

const { matchesCron } = require("../../../shared/core/time/cron-match");
const { downloadFailure } = require("../../../shared/core/network/profile-download-failure");

/** @typedef {import("./home-runtime").HomeRuntimeDependencies} RuntimeDependencies */
/**
 * @typedef {RuntimeDependencies["core"] &
 * Omit<RuntimeDependencies["ports"], "connectedStatus"> &
 * Omit<RuntimeDependencies["environment"], "getDns" | "showPacFeedback"> &
 * Omit<RuntimeDependencies["desktop"], "hasDnsChange"> &
 * Omit<RuntimeDependencies["observers"], "connectedStatus"> &
 * RuntimeDependencies["shortcuts"] &
 * RuntimeDependencies["startup"] &
 * Omit<RuntimeDependencies["network"], "restoreDns" | "hasDnsChange"> &
 * Omit<RuntimeDependencies["desktopObservers"], "systemProxyStatus"> &
 * Pick<RuntimeDependencies["events"], "mousetrap"> &
 * RuntimeDependencies["content"]} HomeCompositionCapabilities
 */
/**
 * @typedef {object} HomeCompositionValues
 * @property {Pick<import("../../core/native/repository-client").ProfilesRepositoryClient, "modificationTimes" | "readProfile" | "reviewProfile" | "openDirectory" | "loadAsync">} profileFiles
 * @property {{SYSTEM_PROXY: string | number | symbol}} proxyStatus
 * @property {typeof import("../../core/i18n/moment")} moment
 * @property {typeof import("../../../shared/core/time/cron-match").CronSchedule} cron
 * @property {HomeCompositionCapabilities["electron"] & {ipcRenderer: import("../../../shared/core/ipc/contracts").RendererIpc}} electron
 * @property {() => import("../../../shared/core/i18n/language").TranslationClient} getLanguage
 * @property {ReturnType<typeof import("../../../shared/core/runtime/browser-path").createBrowserPath>} path
 * @property {ReturnType<typeof import("../../../shared/core/runtime/interval-scheduler").createIntervalScheduler>} scheduler
 */
/** @typedef {ReturnType<RuntimeDependencies["core"]["getLanguage"]>} HomeCompositionLanguage */
/**
 * @typedef {Omit<HomeCompositionCapabilities, "getLanguage" | "electron" | "path" | "scheduler" |
 * "runtimeProcess" | "proxyStatus" | "lodash"> & HomeCompositionValues & {lodash:
 * HomeCompositionCapabilities["lodash"] & Pick<typeof import("lodash"), "isEqual" | "capitalize">,
 * runtimeProcess: {platform: NodeJS.Platform, arch: string}}} HomeCompositionDependencies
 */
/** @typedef {{getDns: RuntimeDependencies["environment"]["getDns"], restoreDns: RuntimeDependencies["network"]["restoreDns"], hasDnsChange: RuntimeDependencies["network"]["hasDnsChange"], showPacFeedback: RuntimeDependencies["environment"]["showPacFeedback"]}} HomeNetworkComposition */

// Adapt legacy page construction once; every behavior owner receives only its
// named capability group and never the entire renderer composition object.
/** @param {HomeCompositionDependencies} dependencies @param {HomeNetworkComposition} network */
function createHomeRuntimeDependencies(dependencies, { getDns, restoreDns, hasDnsChange, showPacFeedback }) {
    const {
        cache,
        keys,
        runtimeProcess,
        getLanguage,
        connectionStatus,
        sleep,
        electron,
        path,
        updateYaml,
        showMessageBox,
        checkMixedPort,
        getPort,
        notify,
        mousetrap,
        logger,
        downloadProfile,
        cron,
        moment,
        isMacOS,
        isWindows,
        startPacServer,
        serviceStatus,
        serviceActiveStatus,
        lodash,
        yaml,
        scheduler,
        proxyStatus,
        getWlanInterfaces,
        detectInterface
    } = dependencies;
    /** @type {RuntimeDependencies} */
    const groups = {
        core: { cache, keys, runtimeProcess, getLanguage, connectionStatus, sleep },
        content: { publicContent: dependencies.publicContent, electron, runtimeProcess, cache, keys },
        ports: {
            electron,
            path,
            updateYaml,
            showMessageBox,
            getLanguage,
            checkMixedPort,
            readMixedPort: dependencies.readMixedPort,
            getPort,
            sleep,
            notify,
            connectedStatus: connectionStatus.CONNECTED
        },
        events: {
            ipcRenderer: electron.ipcRenderer,
            mousetrap,
            window: globalThis.window,
            onError: () => logger.warn("Home background operation failed")
        },
        updates: {
            profileFiles: dependencies.profileFiles,
            downloadProfile,
            getLanguage,
            schedule: {
                matchesCron: (expression, now) => matchesCron(cron, expression, moment(now)),
                expired: (at, hours, now) => moment(at).add(hours, "hours").isBefore(moment(now))
            },
            reportFailure: (cause) => {
                const labels = getLanguage();
                logger.warn(labels.profileUpdateFail());
                notify(labels.profileUpdateFail(), downloadFailure(labels, cause).message);
            }
        },
        environment: {
            electron,
            cache,
            keys,
            path,
            isMacOS,
            isWindows,
            getDns,
            startPacServer,
            serviceStatus,
            serviceActiveStatus,
            showPacFeedback,
            logger,
            getLanguage
        },
        desktop: {
            electron,
            lodash,
            cache,
            keys,
            downloadProfile,
            notify,
            getLanguage,
            logger,
            isWindows,
            hasDnsChange
        },
        observers: { electron, logger, connectedStatus: connectionStatus.CONNECTED, getLanguage, notify },
        desktopObservers: {
            electron,
            scheduler,
            yaml,
            systemProxyStatus: proxyStatus.SYSTEM_PROXY,
            cache,
            keys
        },
        shortcuts: { electron, showMessageBox, getLanguage },
        network: {
            yaml,
            cache,
            keys,
            getWlanInterfaces,
            detectInterface,
            restoreDns,
            hasDnsChange,
            isMacOS,
            lodash,
            logger
        },
        startup: { connectionStatus, cache, keys, notify, getLanguage }
    };
    return groups;
}

module.exports = { createHomeRuntimeDependencies };
