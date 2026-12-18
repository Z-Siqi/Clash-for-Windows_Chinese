// @ts-check
"use strict";

/** @typedef {import("./home-runtime").HomeRuntimeHost} Home */
/** @typedef {import("./home-runtime").HomeRuntime} Runtime */
/** @param {(home: Home) => Runtime} runtime */
function createHomeRuntimeMethods(runtime) {
    /** @template {unknown[]} Args @template Result @param {(owner: Runtime, ...args: Args) => Result} action @returns {(this: Home, ...args: Args) => Result} */
    function forward(action) {
        return function (...args) {
            return action(runtime(this), ...args);
        };
    }
    return {
        setDirectoryRecoveryExit: forward((owner, /** @type {(() => Promise<boolean | void>) | undefined} */ handler) =>
            owner.setDirectoryRecoveryExit(handler)
        ),
        offerDirectoryRecoveryExit: forward((owner) => owner.offerDirectoryRecoveryExit()),
        setSSIDOptions: forward((owner) => owner.network.ssid()),
        resetDNS: forward((owner) => owner.network.resetDns()),
        detectInterfaceName: forward((owner) => owner.network.detectInterface()),
        resetSystemProxySettings: forward((owner) => owner.network.requestProxyReset()),
        resolveMixedPortConflict: forward((owner) => owner.ports.recover()),
        checkMixedPortConflict: forward((owner) => owner.ports.check()),
        killClashCore: forward((owner) => owner.core.stop()),
        handlerRestartClash: forward((owner, /** @type {Parameters<Runtime["core"]["restart"]>[0]} */ options) =>
            owner.core.restart(options)
        ),
        spawnClash: forward((owner) => owner.core.spawn()),
        getClashStatus: forward((owner) => owner.core.status()),
        waitForCoreReady: forward((owner) => owner.core.ready()),
        prepareStartupProfiles: forward((owner, /** @type {() => unknown} */ action) =>
            owner.coordination.prepare(owner.home, action)
        ),
        applyStartupProfile: forward((owner) => owner.coordination.apply(owner.home)),
        profileUpdater: forward((owner) => owner.updates.update()),
        checkForUpdate: forward((owner) => owner.content.check()),
        preDownloadAds: forward((owner) => owner.content.ads()),
        rebindShortcut: forward(
            (
                owner,
                /** @type {string | undefined} */ shortcut,
                /** @type {string | undefined} */ previous,
                /** @type {import("./shortcut-controller").ShortcutAction} */ callback,
                /** @type {string} */ action
            ) => owner.shortcuts.rebind(shortcut, previous, callback, action)
        )
    };
}

module.exports = { createHomeRuntimeMethods };
