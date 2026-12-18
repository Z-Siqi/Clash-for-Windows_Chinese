// @ts-check
"use strict";

const { HomeStartupEnvironment } = require("./startup-environment");

/** @typedef {import("./startup-environment").StartupEnvironmentDependencies} EnvironmentDependencies */
/**
 * @typedef {object} StartupEnvironmentHome
 * @property {boolean} stopping
 * @property {boolean} devMode
 * @property {import("./startup-environment").StartupSettings} settings
 * @property {string} clashPath
 * @property {string} currentRoutePath
 * @property {number | null} startTime
 * @property {string} userPath
 * @property {boolean} portableMode
 * @property {number} innerServerPort
 * @property {{replace: (route: {path: string}) => Promise<unknown>}} $router
 * @property {(value: {isShow: boolean}) => void} setIsWindowShow
 * @property {(value: {isDevMode: boolean}) => void} setIsDevMode
 * @property {(value: {path: string}) => void} setExePath
 * @property {(value: {shouldUseDarkTheme: boolean}) => void} setShouldUseDarkTheme
 * @property {(value: {path: string}) => void} setClashPath
 * @property {(value: {path: string}) => void} setProfilesPath
 * @property {(value: {isLocal: boolean}) => void} setIsLocalMode
 * @property {(value: {dns: string[]}) => void} setUserDNS
 * @property {() => Promise<unknown>} initConfigFolder
 * @property {() => Promise<unknown>} loadConfData
 * @property {() => Promise<unknown>} loadSettings
 * @property {() => {randomizePorts: (lightweight: boolean) => Promise<unknown>}} createConfigurationRuntime
 */
/**
 * @typedef {object} EnvironmentAdapterDependencies
 * @property {{ipcRenderer: EnvironmentDependencies["ipc"]}} electron
 * @property {{get: (key: string) => unknown}} cache
 * @property {{IS_LIGHTWEIGHT_MODE_CLOSE: string}} keys
 * @property {{join: (...parts: string[]) => string}} path
 * @property {() => boolean} isMacOS
 * @property {() => boolean} isWindows
 * @property {EnvironmentDependencies["services"]["dns"]} getDns
 * @property {EnvironmentDependencies["services"]["pac"]} startPacServer
 * @property {EnvironmentDependencies["services"]["serviceStatus"]} serviceStatus
 * @property {unknown} serviceActiveStatus
 * @property {(home: StartupEnvironmentHome, result: unknown, error?: unknown) => Promise<unknown>} showPacFeedback
 * @property {{info: (message: string) => void}} logger
 * @property {() => {appStartWithMode: () => string, httpStartAt: () => string, httpFailStart: () => string}} getLanguage
 */

/** @param {StartupEnvironmentHome} home @param {EnvironmentAdapterDependencies} dependencies */
function createHomeStartupEnvironment(home, dependencies) {
    const {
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
    } = dependencies;
    return new HomeStartupEnvironment({
        ipc: electron.ipcRenderer,
        state: {
            read: () => ({
                stopping: home.stopping,
                devMode: home.devMode,
                settings: home.settings,
                clashPath: home.clashPath
            }),
            visible: (isShow) => home.setIsWindowShow({ isShow }),
            started: () => {
                home.startTime = Date.now();
            },
            development: (isDevMode) => home.setIsDevMode({ isDevMode }),
            executable: (executable) => home.setExePath({ path: executable }),
            theme: (shouldUseDarkTheme) => home.setShouldUseDarkTheme({ shouldUseDarkTheme }),
            paths: (userPath, clashPath, portable) => {
                home.userPath = userPath;
                home.portableMode = portable;
                home.setClashPath({ path: clashPath });
            },
            profiles: (folder) => home.setProfilesPath({ path: folder }),
            local: (isLocal) => home.setIsLocalMode({ isLocal }),
            dns: (dns) => home.setUserDNS({ dns })
        },
        view: {
            restoreRoute: () => home.$router.replace({ path: home.currentRoutePath }),
            pac: (result, error) => showPacFeedback(home, result, error)
        },
        configuration: {
            initialize: () => home.initConfigFolder(),
            loadConfiguration: () => home.loadConfData(),
            loadSettings: () => home.loadSettings(),
            randomizePorts: (lightweight) => home.createConfigurationRuntime().randomizePorts(lightweight)
        },
        services: { dns: getDns, pac: startPacServer, serviceStatus, activeStatus: serviceActiveStatus },
        platform: {
            join: (...parts) => path.join(...parts),
            isMac: isMacOS,
            isWindows,
            lightweight: () => !!cache.get(keys.IS_LIGHTWEIGHT_MODE_CLOSE)
        },
        report: (event) => {
            if (event === "mode")
                logger.info(`${getLanguage().appStartWithMode()}${home.devMode ? "dev" : "production"}`);
            else if (event === "dns-failed") logger.info("Failed to read user DNS settings");
            else if (event === "pac-started") logger.info(`${getLanguage().httpStartAt()}${home.innerServerPort}`);
            else logger.info(getLanguage().httpFailStart());
        }
    });
}

module.exports = { createHomeStartupEnvironment };
