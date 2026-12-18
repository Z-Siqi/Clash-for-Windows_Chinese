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
    async runOnce() {
        const { state, environment, desktop, core, profiles, background } = this.dependencies;
        if (!this.alive()) return;
        try {
            if (!(await environment.prepareDesktop()) || !this.alive()) return;
            desktop.bind();
            if (!(await environment.prepareConfiguration()) || !this.alive()) return;
            core.poll();
            await core.publishController();
            if (!this.alive()) return;
            await core.start();
            if (!this.alive()) return;
            const ready = await core.ready();
            if (!this.alive()) return;
            if (!ready) {
                core.failed();
                return;
            }
            core.connected();
            // List recovery cannot block authenticated base Core availability.
            await profiles.recover();
            if (!this.alive()) return;
            background.announce();
            await profiles.detectInterface();
            if (!this.alive()) return;
            await profiles.ssid();
            if (!this.alive()) return;
            await profiles.apply();
            if (!this.alive()) return;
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
