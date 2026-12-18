// @ts-check
"use strict";

/** @typedef {import("./profile-download-snapshot").WorkerProfileSnapshot} WorkerProfileSnapshot */
/** @typedef {import('../../core/native/dashboard-document-lifetime').DocumentOwner} DownloadSender */
/** @typedef {{on: (event: "exit" | "message", listener: (message: unknown) => void) => unknown, postMessage: (message: unknown) => void, kill: () => unknown}} DownloadWorker */
/** @typedef {{sender: DownloadSender, cancelled: boolean, interrupt?: () => void, worker?: DownloadWorker, timer?: unknown, release?: () => void, task?: Promise<unknown>}} DownloadJob */
/**
 * @typedef {{worker: {start: () => DownloadWorker}, clock: {schedule: (callback: () => void,
 * delay: number) => unknown, cancel: (timer: unknown) => void}, lifetime: {subscribe: (sender: DownloadSender,
 * retire: () => void) => () => void}, notifications: {display: (message: Record<string,
 * unknown>) => void}}} DownloadJobDependencies
 */

// Reserve before preparing any asynchronous snapshot. Cancellation keeps that
// slot until its reader finishes, so a cancelled flood cannot exceed four jobs.
class ProfileDownloadJobs {
    #dependencies;
    /** @type {Map<number, DownloadJob>} */
    #jobs = new Map();
    #disposed = false;
    /** @param {DownloadJobDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }
    /** @param {DownloadJob} job */
    #retire(job) {
        job.cancelled = true;
        job.interrupt?.();
    }
    /** @param {DownloadSender} sender @param {unknown} id @param {(current: () => boolean) => Promise<WorkerProfileSnapshot>} prepare @param {() => boolean} authorized */
    start(sender, id, prepare, authorized) {
        if (
            this.#disposed ||
            !Number.isSafeInteger(id) ||
            typeof id !== "number" ||
            id < 1 ||
            this.#jobs.has(id) ||
            this.#jobs.size >= 4
        )
            throw Error("Invalid profile download job");
        /** @type {DownloadJob} */
        const job = { sender, cancelled: false };
        this.#jobs.set(id, job);
        const task = this.#run(id, job, prepare, authorized);
        job.task = task;
        return task;
    }
    /** @param {number} id @param {DownloadJob} job @param {(current: () => boolean) => Promise<WorkerProfileSnapshot>} prepare @param {() => boolean} authorized */
    async #run(id, job, prepare, authorized) {
        const current = () => !this.#disposed && !job.cancelled && this.#jobs.get(id) === job && authorized();
        try {
            job.release = this.#dependencies.lifetime.subscribe(job.sender, () => this.#retire(job));
            const snapshot = await prepare(current);
            if (!current()) throw Error("Profile download preparation cancelled");
            return await this.#process(job, snapshot);
        } catch (error) {
            const code =
                error &&
                typeof error === "object" &&
                "code" in error &&
                typeof error.code === "string" &&
                /^CFW_[A-Z_]+$/.test(error.code)
                    ? error.code
                    : "CFW_PROFILE_DOWNLOAD_FAILED";
            // Never let filesystem paths, parser text or controller data cross IPC.
            throw Object.assign(Error("Profile download worker failed"), { code });
        } finally {
            if (this.#jobs.get(id) === job) this.#jobs.delete(id);
            for (const cleanup of [
                () => {
                    if (job.timer !== undefined) this.#dependencies.clock.cancel(job.timer);
                },
                () => job.worker?.kill(),
                () => job.release?.()
            ]) {
                try {
                    cleanup();
                } catch (_closed) {
                    /* Closing resources cannot skip the remaining job cleanup. */
                }
            }
        }
    }
    /** @param {DownloadJob} job @param {WorkerProfileSnapshot} snapshot */
    #process(job, snapshot) {
        const worker = this.#dependencies.worker.start();
        job.worker = worker;
        return new Promise((resolve, reject) => {
            let settled = false;
            /** @param {boolean} failed @param {unknown} [value] */
            const finish = (failed, value) => {
                if (settled) return;
                settled = true;
                if (failed) reject(Error("Profile download worker failed"));
                else resolve(value);
            };
            job.interrupt = () => finish(true);
            worker.on("exit", () => finish(true));
            worker.on("message", (incoming) => {
                if (settled || !incoming || typeof incoming !== "object") return;
                const message = /** @type {Record<string, unknown>} */ (incoming);
                if (message.type === "result") finish(!message.ok, message.value);
                else if (message.type === "notify" && snapshot.notifications) {
                    try {
                        this.#dependencies.notifications.display(message);
                    } catch (_unavailable) {
                        /* An optional desktop notification cannot change the download result. */
                    }
                }
            });
            job.timer = this.#dependencies.clock.schedule(
                () => finish(false, snapshot.timeoutResult),
                snapshot.workerTimeout
            );
            if (!settled) worker.postMessage(snapshot.payload);
        });
    }
    /** @param {DownloadSender} sender @param {unknown} id */
    cancel(sender, id) {
        if (typeof id !== "number") return;
        const job = this.#jobs.get(id);
        if (job?.sender === sender) this.#retire(job);
    }
    async dispose() {
        this.#disposed = true;
        const jobs = [...this.#jobs.values()];
        for (const job of jobs) this.#retire(job);
        await Promise.allSettled(jobs.map((job) => job.task));
    }
}

module.exports = { ProfileDownloadJobs };
