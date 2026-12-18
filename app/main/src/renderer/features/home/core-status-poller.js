// @ts-check
"use strict";

/**
 * @typedef {object} CorePollHome
 * @property {boolean} [stopping]
 * @property {number} coreRunRevision
 * @property {number} controllerPort
 * @property {number} profileApplyRevision
 * @property {boolean} coreStatusPending
 * @property {string | number | symbol} clashStatus
 * @property {boolean} isWindowShow
 * @property {number} clashAxiosFlyingRequestCount
 * @property {() => Promise<string | number | symbol>} getClashStatus
 * @property {(payload: {status: string | number | symbol}) => void} setClashStatus
 */

class CoreStatusPoller {
    /** @param {CorePollHome} home @param {{CONNECTED: string | number | symbol, DISCONNECTED: string | number | symbol}} statuses */
    constructor(home, statuses) {
        this.home = home;
        this.statuses = statuses;
        this.observed = this.identity();
        this.failures = 0;
        this.probing = false;
    }
    identity() {
        return [this.home.coreRunRevision, this.home.controllerPort, this.home.profileApplyRevision];
    }
    /** @param {number[]} left @param {number[]} right */
    same(left, right) {
        return left.every((value, index) => value === right[index]);
    }
    async poll() {
        const home = this.home;
        const current = this.identity();
        if (!this.same(current, this.observed)) {
            this.observed = current;
            this.failures = 0;
        }
        // Startup/reload operations supply readiness; their transients must
        // retire the old background failure streak.
        if (home.stopping || home.coreStatusPending) {
            this.failures = 0;
            return;
        }
        if (
            this.probing ||
            (home.clashStatus === this.statuses.CONNECTED && !home.isWindowShow) ||
            home.clashAxiosFlyingRequestCount >= 5
        )
            return;
        this.probing = true;
        try {
            const status = await home.getClashStatus();
            if (home.stopping || !this.same(current, this.identity()) || home.coreStatusPending) {
                this.failures = 0;
                return;
            }
            if (status === this.statuses.CONNECTED) {
                this.failures = 0;
                home.setClashStatus({ status });
            } else if (status === this.statuses.DISCONNECTED && ++this.failures >= 5) {
                this.failures = 0;
                home.setClashStatus({ status });
            }
        } finally {
            this.probing = false;
        }
    }
}

/** @param {CorePollHome} home @param {{CONNECTED: string | number | symbol, DISCONNECTED: string | number | symbol}} statuses */
function createCoreStatusPoller(home, statuses) {
    const owner = new CoreStatusPoller(home, statuses);
    return () => owner.poll();
}

module.exports = { CoreStatusPoller, createCoreStatusPoller };
