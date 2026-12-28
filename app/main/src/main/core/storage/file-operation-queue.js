// @ts-check
"use strict";

/** Preserves admission order while resolving aliases, then serializes each file. */
class FileOperationQueue {
    /** @type {Promise<void>} */ #admissions = Promise.resolve();
    /** @type {Map<string,Promise<unknown>>} */ #files = new Map();
    /** @param {string} key */
    hasPending(key) {
        return this.#files.has(key);
    }
    /** @template T @param {()=>Promise<{key:string,action:()=>Promise<T>}>} prepare @returns {Promise<T>} */
    run(prepare) {
        const admission = this.#admissions.then(async () => {
            const { key, action } = await prepare();
            const previous = this.#files.get(key) || Promise.resolve();
            const task = previous
                .catch(() => {
                    /* A failed file operation must not poison later reads or saves. */
                })
                .then(action);
            this.#files.set(key, task);
            const release = () => {
                if (this.#files.get(key) === task) this.#files.delete(key);
            };
            void task.then(release, release);
            // Do not hold admission of other files through a slow write/fsync.
            return { task };
        });
        this.#admissions = admission.then(
            () => undefined,
            () => undefined
        );
        return admission.then(({ task }) => task);
    }
}
module.exports = { FileOperationQueue };
