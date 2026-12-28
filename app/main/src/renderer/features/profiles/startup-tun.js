// @ts-check
"use strict";

const { CORE_TYPES } = require("../../../shared/core/clash-core/core-selection");
const { profileInputs } = require("./profile-target");

/** @typedef {import("./profile-application-types").RefreshView} View */

// Kept only on the failed request in the owning profile session. A read can
// establish readiness to turn TUN off, never that the original PUT succeeded.
class StartupTunAttempt {
    #inputs;
    /** @param {View} view @param {import("./profile-target").ProfileTarget} target */
    constructor(view, target) {
        this.target = target;
        this.#inputs = profileInputs(view);
    }
    /** @param {View} view */
    matches(view) {
        return view.isTunEnable && this.sameInputs(view);
    }
    /** @param {View} view */
    sameInputs(view) {
        return (
            !view.tun2socks &&
            !view.stopping &&
            !view.isAppSuspend &&
            !view.profileSelectionUnconfirmed &&
            !(view.isMixinEnable && Number(view.settings.mixinType) === 1) &&
            this.target.sameSession(view) &&
            this.target.matchesStartup(view.profiles) &&
            this.#inputs === profileInputs(view)
        );
    }
    /** @param {View} view @param {number} timeout @returns {Promise<"active"|"inactive"|"legacy"|false>} */
    async readState(view, timeout) {
        const { status, data } = await view.clashApi.getConfig({ timeout });
        if (status !== 200 || !data || typeof data !== "object") return false;
        // Legacy Clash omits tun entirely. Its reply confirms that the
        // controller is up but says nothing about the adapter.
        if (!Object.hasOwn(data, "tun"))
            return view.settings.proxyCore === CORE_TYPES.CLASH &&
                typeof data.mode === "string" &&
                ["rule", "direct", "global", "script"].includes(data.mode.toLowerCase())
                ? "legacy"
                : false;
        const tun = data.tun;
        if (!tun || typeof tun !== "object" || !("enable" in tun) || typeof tun.enable !== "boolean") return false;
        return tun.enable ? "active" : "inactive";
    }
    /** @param {View} view @param {(ms:number)=>Promise<unknown>} sleep @param {()=>boolean} current
     * @returns {Promise<"active"|"inactive"|"legacy"|false>} */
    async ready(view, sleep, current) {
        const deadline = Date.now() + 3500;
        let offReports = 0;
        // Startup can still be enabling the adapter after the HTTP connection failed.
        // Bound both the time and the number of reads, including a stopped clock.
        for (let attempt = 0; attempt < 15 && current() && this.matches(view); attempt++) {
            const remaining = deadline - Date.now();
            if (remaining <= 0) break;
            const state = await this.readState(view, remaining);
            if (Date.now() > deadline) return false;
            if (state !== "inactive") return state;
            offReports++;
            const pause = Math.min(250, deadline - Date.now());
            if (attempt < 14 && current() && pause > 0) await sleep(pause);
        }
        // The first enable may have failed, or a prior disable may have
        // succeeded without an acknowledgement. A stable off report permits
        // this explicit off request only. Its own PUT still needs a 204.
        return offReports >= 2 && current() && this.matches(view) ? "inactive" : false;
    }
}

module.exports = { StartupTunAttempt };
