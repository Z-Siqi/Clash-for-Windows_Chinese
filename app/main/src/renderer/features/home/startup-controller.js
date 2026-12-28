// @ts-check
"use strict";

/**
 * @typedef {object} HomeStartupDependencies
 * @property {{stopping: () => boolean, initializing: () => boolean}} state
 * @property {{prepareDesktop: () => Promise<boolean>, prepareConfiguration: () => Promise<boolean>}} environment
 * @property {{bind: () => void, shortcuts: () => void}} desktop
 * @property {{poll: () => void, publishController: () => Promise<unknown>, start: () => Promise<unknown>, ready: () => Promise<boolean>, connected: () => void, failed: () => void}} core
 * @property {{recover: () => Promise<unknown>, detectInterface: () => Promise<unknown>, ssid: () => Promise<unknown>, apply: () => Promise<unknown>, finish: () => Promise<unknown>}} profiles
 * @property {{announce: () => void, start: () => void}} background
 */

// One run owns startup from desktop discovery through the final saved-profile
// apply. Teardown retires every continuation without concealing active failures.
class HomeStartupController {
    /** @param {HomeStartupDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
        this.closed = false;
        this.awaitingConnection = false;
        /** @type {Promise<void> | null} */
        this.running = null;
    }
    alive() {
        return !this.closed && !this.dependencies.state.stopping();
    }
    run() {
        if (!this.running) this.running = this.runOnce();
        return this.running;
    }
    async startCore() {
        const { environment, desktop, core } = this.dependencies;
        if (!(await environment.prepareDesktop()) || !this.alive()) return false;
        desktop.bind();
        if (!(await environment.prepareConfiguration()) || !this.alive()) return false;
        core.poll();
        await core.publishController();
        if (!this.alive()) return false;
        await core.start();
        if (!this.alive()) return false;
        const ready = await core.ready();
        if (!this.alive()) return false;
        if (!ready) {
            this.awaitingConnection = true;
            core.failed();
            return false;
        }
        core.connected();
        return true;
    }
    // Keep no launch credentials or old selection across the timeout. The
    // first connected session owns the missing part of startup.
    /** @param {() => boolean} begin */
    resumeAfterTimeout(begin, afterUserAction = false) {
        if (!this.awaitingConnection || !this.alive()) return;
        this.awaitingConnection = false;
        this.running = this.runOnce(begin, afterUserAction);
        return this.running;
    }
    /** @param {() => boolean} [beginLate] */
    async runOnce(beginLate, afterUserAction = false) {
        const { state, desktop, profiles, background } = this.dependencies;
        if (!this.alive()) return;
        try {
            if (!beginLate && (!(await this.startCore()) || !this.alive())) return;
            const restore = !beginLate || beginLate();
            // List recovery cannot block authenticated base Core availability.
            if (restore) await profiles.recover();
            if (!this.alive()) return;
            background.announce();
            if (restore) {
                await profiles.detectInterface();
                if (!this.alive()) return;
                if (!afterUserAction) await profiles.ssid();
                if (!this.alive()) return;
                await profiles.apply();
                if (!this.alive()) return;
            }
            await profiles.finish();
            if (!this.alive()) return;
            background.start();
            if (!this.alive()) return;
            desktop.shortcuts();
        } catch (error) {
            if (this.alive()) throw error;
        } finally {
            if (this.alive() && state.initializing()) await profiles.finish();
        }
    }
    dispose() {
        this.closed = true;
    }
}

module.exports = { HomeStartupController };
