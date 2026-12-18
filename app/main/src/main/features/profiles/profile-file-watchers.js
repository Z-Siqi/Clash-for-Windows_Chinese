// @ts-check
"use strict";

/** @typedef {{isDestroyed: () => boolean}} WatchSender */
/** @typedef {{close: () => void, once: (event: "close", listener: () => void) => unknown, on: (event: "error", listener: () => void) => unknown}} NativeWatcher */
/** @typedef {{watcher: NativeWatcher, active: boolean, closed: Promise<void>, reads: Set<Promise<void>>}} WatchSession */
/** @typedef {{files: {watch: (folder: string, changed: (event: string, filename: unknown) => void) => NativeWatcher}, snapshots: {load: (folder: string) => Promise<{files: {time: string}[]}>}, notifications: {notify: (sender: WatchSender, filename: string) => void}}} ProfileWatcherDependencies */

// A stop acknowledgement covers native handle closure and snapshots already
// started by watch events. Windows cannot remove the directory while either is
// still live, and a retired generation must never notify its replacement.
class ProfileFileWatchers {
    #dependencies;
    /** @type {Map<WatchSender, WatchSession>} */
    #sessions = new Map();
    /** @type {Map<WatchSender, Promise<void>>} */
    #tails = new Map();
    #disposed = false;
    /** @type {Promise<void> | undefined} */
    #disposing;
    /** @param {ProfileWatcherDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }
    /** @param {WatchSender} sender @param {() => Promise<void>} action */
    #queue(sender, action) {
        const previous = this.#tails.get(sender) || Promise.resolve();
        const task = previous
            .catch(() => {
                // A rejected setup must not prevent a subsequent stop or retry.
            })
            .then(action);
        this.#tails.set(sender, task);
        const settled = () => {
            if (this.#tails.get(sender) === task) this.#tails.delete(sender);
        };
        task.then(settled, settled);
        return task;
    }
    /** @param {WatchSender} sender @param {string} folder */
    start(sender, folder) {
        if (this.#disposed) return Promise.reject(Error("Profile file watchers are disposed"));
        return this.#queue(sender, async () => {
            await this.#close(sender);
            // Validate before opening the native watcher, within the same queue
            // as stop so closing during initialization cannot leave a late watch.
            await this.#dependencies.snapshots.load(folder);
            if (this.#disposed || sender.isDestroyed()) return;
            /** @type {Set<Promise<void>>} */
            const reads = new Set();
            /** @type {() => void} */
            let closed;
            /** @type {Promise<void>} */
            const completion = new Promise((resolve) => {
                closed = resolve;
            });
            const watcher = this.#dependencies.files.watch(folder, (_event, filename) => {
                if (
                    !session.active ||
                    sender.isDestroyed() ||
                    typeof filename !== "string" ||
                    !/\.ya?ml$/i.test(filename) ||
                    filename === "list.yml"
                )
                    return;
                const task = Promise.resolve()
                    .then(() => this.#dependencies.snapshots.load(folder))
                    .then((current) => {
                        if (
                            session.active &&
                            this.#sessions.get(sender) === session &&
                            !sender.isDestroyed() &&
                            current.files.some((profile) => profile.time === filename)
                        )
                            this.#dependencies.notifications.notify(sender, filename);
                    })
                    .catch(() => {
                        // A file changing during its snapshot retries on the next event.
                    });
                reads.add(task);
                task.then(() => reads.delete(task));
            });
            const session = { watcher, active: true, closed: completion, reads };
            this.#sessions.set(sender, session);
            watcher.once("close", () => {
                session.active = false;
                closed();
            });
            watcher.on("error", () => {
                session.active = false;
                this.stop(sender).catch(() => {
                    // The native watcher is already unusable; later setup retries.
                });
            });
        });
    }
    /** @param {WatchSender} sender */
    async #close(sender) {
        const session = this.#sessions.get(sender);
        if (!session) return;
        session.active = false;
        session.watcher.close();
        await Promise.all([session.closed, ...session.reads]);
        if (this.#sessions.get(sender) === session) this.#sessions.delete(sender);
    }
    /** @param {WatchSender} sender */
    stop(sender) {
        // Retire delivery immediately, before a queued setup/stop reaches native IO.
        const session = this.#sessions.get(sender);
        if (session) session.active = false;
        return this.#queue(sender, () => this.#close(sender));
    }
    dispose() {
        if (this.#disposing) return this.#disposing;
        this.#disposed = true;
        this.#disposing = Promise.all(
            [...new Set([...this.#sessions.keys(), ...this.#tails.keys()])].map((sender) => this.stop(sender))
        ).then(() => undefined);
        return this.#disposing;
    }
}

module.exports = { ProfileFileWatchers };
