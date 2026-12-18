// @ts-check
"use strict";
const { createRedactedLogStream } = require("./redacted-log-stream");

/**
 * @typedef {object} LocalCoreDependencies
 * @property {Pick<typeof import("node:child_process"), "spawn">} childProcess
 * @property {string} binaryPath
 * @property {string} clashPath
 * @property {Pick<typeof import("node:path"), "dirname">} path
 * @property {() => void} onReady
 * @property {() => void} onClosed
 * @property {{error(message: string): void}} logger
 */

class LocalCoreProcess {
    #child;
    /** @type {Promise<void>} */
    #spawned;
    /** @type {Promise<void>} */
    #closed;
    #exited = false;
    #childClosed = false;
    /** @type {import("node:stream").Writable | undefined} */
    #log;
    #logClosed = Promise.resolve();
    #pipesClosed = Promise.resolve();
    #finishPipes = () => {
        /* No log capture has been attached yet. */
    };

    /** @param {LocalCoreDependencies} dependencies */
    constructor({ childProcess, binaryPath, clashPath, path, onReady, onClosed, logger }) {
        const child = (this.#child = childProcess.spawn(binaryPath, ["-d", clashPath], {
            cwd: path.dirname(binaryPath),
            windowsHide: true,
            shell: false,
            detached: false,
            stdio: ["ignore", "pipe", "pipe"]
        }));
        this.#spawned = new Promise((resolve, reject) => {
            child.once("spawn", () => resolve());
            child.once("error", () => reject(new Error("Packaged core failed to start")));
        });
        // Log setup can throw before the lifecycle starts awaiting spawn.
        this.#spawned.catch(() => {
            /* The lifecycle awaits the original promise after log setup. */
        });
        child.on("error", () => logger.error("Packaged core process failed"));
        child.once("exit", () => {
            this.#exited = true;
        });
        this.#closed = new Promise((resolve) => {
            child.once("close", () => {
                this.#exited = true;
                this.#childClosed = true;
                this.#finishPipes();
                this.#pipesClosed
                    .then(() => {
                        this.#log?.end();
                        return this.#logClosed;
                    })
                    .then(() => {
                        onClosed();
                        resolve();
                    });
            });
        });

        let ready = false;
        for (const output of [child.stdout, child.stderr]) {
            let tail = "";
            output.on("data", (chunk) => {
                const message = chunk.toString();
                if (!this.#exited && !ready) {
                    const text = tail + message;
                    if (/\[API\].*listening addr=|RESTful API listening at:/i.test(text)) {
                        ready = true;
                        onReady();
                    }
                    tail = text.slice(-512);
                }
                if (/ERR|level=error/i.test(message)) logger.error("Packaged core reported an error");
            });
        }
    }

    get running() {
        return !this.#exited && Boolean(this.#child.pid);
    }
    get pid() {
        return this.#child.pid;
    }
    get spawned() {
        return this.#spawned;
    }

    /** @param {import("node:stream").Writable} stream @param {() => void} onError @param {unknown[]} [sensitive] */
    captureLogs(stream, onError, sensitive = []) {
        if (this.#childClosed) {
            stream.on("error", onError);
            stream.end();
            return;
        }
        this.#log = stream;
        this.#logClosed = new Promise((resolve) => stream.once("close", () => resolve()));
        const outputs = [this.#child.stdout, this.#child.stderr];
        const filters = outputs.map(() => createRedactedLogStream(sensitive));
        // A child close means no more native output can arrive. Some test
        // adapters omit readable end, so finish their filters explicitly.
        this.#finishPipes = () => {
            for (let index = 0; index < outputs.length; index++) {
                if (!outputs[index].readableEnded && !filters[index].destroyed) {
                    outputs[index].unpipe(filters[index]);
                    filters[index].end();
                }
            }
        };
        this.#pipesClosed = Promise.all(
            filters.map(
                (filter) =>
                    new Promise((resolve) => {
                        filter.once("end", resolve);
                        filter.once("close", resolve);
                    })
            )
        ).then(() => undefined);
        stream.on("error", () => {
            for (let index = 0; index < outputs.length; index++) {
                outputs[index].unpipe(filters[index]);
                filters[index].destroy();
            }
            onError();
        });
        // Either output pipe can close first. Drain both before ending the file.
        for (let index = 0; index < outputs.length; index++) {
            outputs[index].pipe(filters[index]).pipe(stream, { end: false });
        }
    }

    /** @param {number} timeout */
    async stop(timeout) {
        let timer;
        try {
            // Use the owned child handle on Windows as well as POSIX. Killing by
            // a numeric PID could target a different process after the child exits.
            if (this.running) this.#child.kill("SIGKILL");
            await Promise.race([
                this.#closed,
                new Promise((_resolve, reject) => {
                    timer = setTimeout(() => reject(new Error("Timed out stopping the packaged core")), timeout);
                })
            ]);
        } catch (error) {
            if (this.#exited) this.#log?.destroy();
            throw error;
        } finally {
            clearTimeout(timer);
        }
    }
}

module.exports = { LocalCoreProcess };
