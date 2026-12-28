// @ts-check
"use strict";

const { HomeStartupController } = require("./startup-controller");
const { createCoreStatusPoller } = require("./core-status-poller");

/** @typedef {import("./startup-controller").HomeStartupDependencies} StartupDependencies */
/**
 * @typedef {object} HomeStartupHost
 * @property {boolean} stopping
 * @property {boolean} isInitializing
 * @property {boolean} showStartup
 * @property {{checkForUpdates?: boolean}} settings
 * @property {number} coreRunRevision
 * @property {number} controllerPort
 * @property {number} profileApplyRevision
 * @property {boolean} coreStatusPending
 * @property {string | number | symbol} clashStatus
 * @property {boolean} isWindowShow
 * @property {number} clashAxiosFlyingRequestCount
 * @property {() => Promise<string | number | symbol>} getClashStatus
 * @property {(value: {status: string | number | symbol}) => void} setClashStatus
 * @property {(value: {error: string}) => void} appendError
 * @property {() => Promise<unknown>} $nextTick
 * @property {(value: {initializing: boolean}) => Promise<unknown>} handlerRestartClash
 * @property {() => Promise<boolean>} waitForCoreReady
 * @property {() => Promise<unknown>} retryProfiles
 * @property {() => Promise<unknown>} detectInterfaceName
 * @property {() => Promise<unknown>} setSSIDOptions
 * @property {() => Promise<unknown>} applyStartupProfile
 * @property {() => Promise<unknown>} finishStartup
 * @property {() => Promise<unknown>} startUserProcesses
 * @property {() => Promise<unknown>} checkForUpdate
 */
/**
 * @typedef {object} HomeStartupAdapterDependencies
 * @property {() => Promise<unknown>} preloadAds
 * @property {() => Promise<unknown>} updateSubscriptions
 * @property {import("./event-subscriptions").HomeEventSubscriptions} events
 * @property {import("./startup-environment").HomeStartupEnvironment} environment
 * @property {import("./desktop-session").HomeDesktopSession} desktop
 * @property {{CONNECTED: string | number | symbol, DISCONNECTED: string | number | symbol}} connectionStatus
 * @property {{put: (key: string, value: boolean) => unknown}} cache
 * @property {{IS_LIGHTWEIGHT_MODE_CLOSE: string}} keys
 * @property {(title: string, message: string, options?: {hideWindowOnClick: boolean}, callback?: () => void) => unknown} notify
 * @property {() => {clashCoreFailedStartup: () => string, cfwRunInBg: () => string, enjoyFreedom: () => string}} getLanguage
 */

/** @param {HomeStartupHost} home @param {HomeStartupAdapterDependencies} dependencies */
function createHomeStartup(
    home,
    {
        events,
        environment,
        desktop,
        connectionStatus,
        cache,
        keys,
        notify,
        getLanguage,
        preloadAds,
        updateSubscriptions
    }
) {
    return new HomeStartupController({
        state: { stopping: () => home.stopping, initializing: () => home.isInitializing },
        environment,
        desktop,
        core: {
            poll: () => {
                const poll = createCoreStatusPoller(home, connectionStatus);
                events.dispatch(poll);
                for (let index = 0; index < 5; index++) events.timeout(poll, 500 + 500 * index);
                events.interval(poll, 3000);
            },
            publishController: () => home.$nextTick(),
            start: () => home.handlerRestartClash({ initializing: true }),
            ready: () => home.waitForCoreReady(),
            connected: () => home.setClashStatus({ status: connectionStatus.CONNECTED }),
            failed: () => home.appendError({ error: getLanguage().clashCoreFailedStartup() })
        },
        profiles: {
            recover: () => home.retryProfiles(),
            detectInterface: () => home.detectInterfaceName(),
            ssid: () => home.setSSIDOptions(),
            apply: () => home.applyStartupProfile(),
            finish: () => home.finishStartup()
        },
        background: {
            announce: () => {
                cache.put(keys.IS_LIGHTWEIGHT_MODE_CLOSE, false);
                if (home.showStartup) return;
                home.showStartup = true;
                notify(getLanguage().cfwRunInBg(), getLanguage().enjoyFreedom());
            },
            start: () => {
                events.dispatch(() => home.startUserProcesses());
                const checkUpdates = () => (home.settings.checkForUpdates ? home.checkForUpdate() : undefined);
                events.dispatch(checkUpdates);
                events.interval(checkUpdates, 21600000);
                events.dispatch(preloadAds);
                events.interval(updateSubscriptions, 60000);
                events.dispatch(updateSubscriptions);
            }
        }
    });
}

module.exports = { createHomeStartup };
