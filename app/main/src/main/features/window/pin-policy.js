// @ts-check
"use strict";
/** @typedef {{platform:NodeJS.Platform,ozonePlatform?:string,env?:Record<string,string|undefined>}} WindowPinEnvironment */

/** Determines whether Electron's selected compositor can implement window pinning. */
class WindowPinPolicy {
    /** @param {WindowPinEnvironment} environment */
    constructor(environment) {
        this.environment = environment;
    }
    supported() {
        const { platform, ozonePlatform = "", env = {} } = this.environment;
        if (platform !== "linux") return true;
        // Explicit Xwayland can pin even within a native Wayland desktop.
        if (ozonePlatform === "x11") return true;
        if (ozonePlatform && ozonePlatform !== "auto") return false;
        if (env.XDG_SESSION_TYPE === "wayland" || env.WAYLAND_DISPLAY) return false;
        return Boolean(env.DISPLAY);
    }
}
/** @param {WindowPinEnvironment} environment */
function supportsWindowPin(environment) {
    return new WindowPinPolicy(environment).supported();
}
module.exports = { supportsWindowPin, WindowPinPolicy };
