// @ts-check
"use strict";

/** @typedef {ReturnType<typeof setInterval>} TimerHandle */
/** @typedef {() => unknown} ScheduledAction */
/** @typedef {{id: string, intervalId: TimerHandle | -1, callback: ScheduledAction, interval: number, revision: number, running: boolean}} ScheduledTask */
/**
 * @typedef {object} SchedulerDependencies
 * @property {() => boolean} isActive
 * @property {() => string} createId
 * @property {(callback: () => void, delay: number) => TimerHandle} [setIntervalFn]
 * @property {(handle: TimerHandle) => void} [clearIntervalFn]
 * @property {(error: unknown) => void} [onError]
 */

class IntervalScheduler {
    /** @param {SchedulerDependencies} dependencies */
    constructor({
        isActive,
        createId,
        // Browser timer functions require their Window receiver. A forwarding
        // closure keeps class method invocation from changing that receiver.
        setIntervalFn = (callback, delay) => setInterval(callback, delay),
        clearIntervalFn = (handle) => clearInterval(handle),
        onError = () => {
            /* Callers may provide bounded diagnostics for a failed task. */
        }
    }) {
        this.isActive = isActive;
        this.createId = createId;
        this.setInterval = setIntervalFn;
        this.clearInterval = clearIntervalFn;
        this.onError = onError;
        /** @type {Map<string, ScheduledTask>} */
        this.tasks = new Map();
        this.disposed = false;
    }
    /** @param {ScheduledAction} callback @param {number} interval */
    add(callback, interval) {
        if (this.disposed) throw Error("The interval scheduler is disposed");
        const id = this.createId();
        /** @type {ScheduledTask} */
        const task = { id, callback, interval, intervalId: -1, revision: 0, running: false };
        this.tasks.set(id, task);
        if (this.isActive()) this.start(task);
        return id;
    }
    /** @param {ScheduledTask} task */
    start(task) {
        const revision = ++task.revision;
        task.intervalId = this.setInterval(() => {
            if (
                this.disposed ||
                this.tasks.get(task.id) !== task ||
                task.revision !== revision ||
                task.intervalId === -1 ||
                task.running
            )
                return;
            task.running = true;
            Promise.resolve()
                .then(() => {
                    if (!this.disposed && this.tasks.get(task.id) === task && task.revision === revision)
                        return task.callback();
                    return undefined;
                })
                .catch((error) => {
                    try {
                        this.onError(error);
                    } catch (_error) {
                        /* A diagnostic failure must not create an unhandled task rejection. */
                    }
                })
                .finally(() => {
                    task.running = false;
                });
        }, task.interval);
    }
    /** @param {string} id */
    pause(id) {
        const task = this.tasks.get(id);
        if (!task || task.intervalId === -1) return;
        task.revision++;
        this.clearInterval(task.intervalId);
        task.intervalId = -1;
    }
    /** @param {string} id */
    resume(id) {
        const task = this.tasks.get(id);
        if (task && task.intervalId === -1 && !this.disposed) this.start(task);
    }
    /** @param {string} id */
    stop(id) {
        this.pause(id);
        this.tasks.delete(id);
    }
    stopAll() {
        for (const id of this.tasks.keys()) this.stop(id);
    }
    pauseAll() {
        for (const id of this.tasks.keys()) this.pause(id);
    }
    resumeAll() {
        for (const id of this.tasks.keys()) this.resume(id);
    }
    getAll() {
        return [...this.tasks.values()].map((task) => ({ ...task }));
    }
    dispose() {
        this.disposed = true;
        this.stopAll();
    }
}
/** @param {SchedulerDependencies} dependencies */
function createIntervalScheduler(dependencies) {
    return new IntervalScheduler(dependencies);
}
module.exports = { IntervalScheduler, createIntervalScheduler };
