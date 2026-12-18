// @ts-check
"use strict";

/** @typedef {Record<string, number>} ModificationTimes */
/** @typedef {((filename: string) => unknown) & {cancel?: () => void}} DebouncedFileChange */
/** @typedef {import("./profile-view-contracts").ProfileMonitorDependencies} ProfileMonitorDependencies */

// One route lifetime owns its interval, debounce, watcher and asynchronous reads.
// Retired reads remain harmless even when cancellation races native IPC delivery.
class ProfileFileMonitor {
    #dependencies;
    #active = false;
    #disposed = false;
    #folder = "";
    #generation = 0;
    #read = 0;
    /** @type {string | undefined} */
    #interval;
    /** @type {{close: () => void} | undefined} */
    #watcher;
    /** @type {DebouncedFileChange | undefined} */
    #changed;
    /** @param {ProfileMonitorDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }
    isDisposed() {
        return this.#disposed;
    }
    activate() {
        if (this.#active || this.#disposed) return;
        this.#active = true;
        this.#dependencies.view.tick();
        try {
            this.#interval = this.#dependencies.timing.scheduler.add(() => {
                if (this.#disposed) return false;
                this.#dependencies.view.tick();
                return this.refresh();
            }, 60000);
        } catch (_unavailable) {
            // Periodic labels are optional; primary reads and watchers still work.
        }
        return this.synchronize();
    }
    async refresh() {
        const { repository, view } = this.#dependencies;
        const folder = view.directory();
        if (this.#disposed || !repository || !folder) return false;
        const request = ++this.#read;
        try {
            const times = await repository.modificationTimes(folder);
            if (this.#disposed || request !== this.#read || view.directory() !== folder) return false;
            view.publishTimes(times);
            return true;
        } catch (_unavailable) {
            // A changing file or unavailable directory can be retried next time.
            return false;
        }
    }
    async synchronize() {
        const { repository, view, timing } = this.#dependencies;
        const folder = view.directory();
        if (!this.#active || this.#disposed || !repository || this.#folder === folder) return false;
        this.#retireWatcher();
        this.#folder = folder;
        if (!folder) return false;
        const generation = this.#generation;
        const current = () => !this.#disposed && this.#generation === generation && view.directory() === folder;
        view.publishTimes({});
        try {
            const changed = timing.debounce(async (filename) => {
                try {
                    if (!current()) return;
                    await this.refresh();
                    if (current()) await view.reapplySelected(filename);
                } catch (_unavailable) {
                    // A changing or deleted selected file retries on the next event.
                }
            }, 50);
            this.#changed = changed;
            this.#watcher = repository.watch(folder, (filename) => {
                if (current()) return changed(filename);
            });
            return await this.refresh();
        } catch (_unavailable) {
            this.#retireWatcher();
            // A synchronous watch failure must allow a same-directory retry.
            this.#folder = "";
            return false;
        }
    }
    #retireWatcher() {
        this.#generation++;
        this.#read++;
        const changed = this.#changed;
        const watcher = this.#watcher;
        this.#changed = undefined;
        this.#watcher = undefined;
        try {
            changed?.cancel?.();
        } catch (_alreadyRetired) {
            // Any callback that was already queued checks its retired generation.
        }
        try {
            watcher?.close();
        } catch (_unavailable) {
            // Repository window teardown is the final native watcher cleanup.
        }
    }
    dispose() {
        if (this.#disposed) return;
        this.#disposed = true;
        this.#active = false;
        try {
            if (this.#interval !== undefined) this.#dependencies.timing.scheduler.stop(this.#interval);
        } catch (_unavailable) {
            // A queued tick observes disposal even if the scheduler is closing.
        }
        this.#interval = undefined;
        this.#retireWatcher();
    }
}

module.exports = { ProfileFileMonitor };
