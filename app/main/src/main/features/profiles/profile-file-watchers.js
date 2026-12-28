// @ts-check
"use strict";
const { profileSourceDigest } = require("../../../shared/core/storage/profile-source-digest");

/** @typedef {{isDestroyed: () => boolean}} WatchSender */
/** @typedef {{close: () => void, once: (event: "close", listener: () => void) => unknown, on: (event: "error", listener: () => void) => unknown}} NativeWatcher */
/** @typedef {import("node:fs").BigIntStats} Stamp */
/** @typedef {{stat:Stamp,digest:string,kind:"download"|number,receipt?:{committed:boolean}}} PublishedFile */
/** @typedef {[]|[PublishedFile["kind"]]|["replaced-edit",number]} FileOrigin */
/** @typedef {{folder:string,writes:Map<string,PublishedFile>,watcher: NativeWatcher, active: boolean, closed: Promise<void>, reads: Set<Promise<void>>}} WatchSession */
/** @typedef {{files: {watch: (folder: string, changed: (event: string, filename: unknown) => void) => NativeWatcher,stat:(folder:string,name:string)=>Promise<Stamp>}, snapshots: {load: (folder: string) => Promise<{files: {time: string}[]}>,read:(folder:string,name:string)=>Promise<string>}, notifications: {notify: (sender: WatchSender, filename: string,...origin:FileOrigin) => void}}} ProfileWatcherDependencies */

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
    /** @param {WatchSender} sender */
    capture(sender) {
        const session = this.#sessions.get(sender);
        if (!session?.active) return;
        // A new page watching the same directory did not start this operation.
        return (
            /** @type {string} */ folder,
            /** @type {string} */ filename,
            /** @type {PublishedFile} */ published
        ) => {
            if (
                session.active &&
                this.#sessions.get(sender) === session &&
                session.folder === folder &&
                !sender.isDestroyed()
            )
                session.writes.set(filename, published);
        };
    }
    /** @param {WatchSession} session @param {string} filename @param {()=>boolean} live @returns {Promise<FileOrigin>} */
    async #origin(session, filename, live) {
        const published = session.writes.get(filename);
        if (!published) return [];
        const { stat, digest, kind } = published;
        const committed = published.receipt?.committed;
        const { files, snapshots } = this.#dependencies;
        const matches = async () => {
            const actual = await files.stat(session.folder, filename);
            return (
                actual.isFile() &&
                !actual.isSymbolicLink() &&
                actual.dev === stat.dev &&
                actual.ino === stat.ino &&
                actual.mtimeNs === stat.mtimeNs &&
                actual.size === stat.size
            );
        };
        try {
            if (
                (await matches()) &&
                (await profileSourceDigest(await snapshots.read(session.folder, filename))) === digest &&
                (await matches()) &&
                session.writes.get(filename) === published
            )
                return [kind];
            if (committed && typeof kind === "number" && live() && session.writes.get(filename) === published) {
                // The old edit is no longer at this path. The replacement
                // still needs a normal reload, even if that edit already ran.
                session.writes.delete(filename);
                return ["replaced-edit", kind];
            }
        } catch {
            // An unrecognized edit must still take the normal watcher path.
        }
        if (live() && session.writes.get(filename) === published) session.writes.delete(filename);
        return [];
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
            // Native lookups may finish in reverse order. Only the latest
            // event for this filename can publish or invalidate its origin.
            /** @type {Map<string,object>} */
            const latest = new Map();
            const watcher = this.#dependencies.files.watch(folder, (_event, filename) => {
                if (
                    !session.active ||
                    sender.isDestroyed() ||
                    typeof filename !== "string" ||
                    !/\.ya?ml$/i.test(filename) ||
                    filename === "list.yml"
                )
                    return;
                const event = {};
                latest.set(filename, event);
                const task = Promise.resolve()
                    .then(() => this.#dependencies.snapshots.load(folder))
                    .then(async (current) => {
                        const live = () =>
                            latest.get(filename) === event &&
                            session.active &&
                            this.#sessions.get(sender) === session &&
                            !sender.isDestroyed();
                        if (!live()) return;
                        const names = new Set(current.files.map((profile) => profile.time));
                        for (const name of session.writes.keys()) if (!names.has(name)) session.writes.delete(name);
                        if (!names.has(filename)) return;
                        const origin = await this.#origin(session, filename, live);
                        if (live()) this.#dependencies.notifications.notify(sender, filename, ...origin);
                    })
                    .catch(() => {
                        // A file changing during its snapshot retries on the next event.
                    });
                reads.add(task);
                task.then(() => {
                    reads.delete(task);
                    if (latest.get(filename) === event) latest.delete(filename);
                });
            });
            /** @type {WatchSession} */
            const session = { folder, writes: new Map(), watcher, active: true, closed: completion, reads };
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
        session.writes.clear();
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
