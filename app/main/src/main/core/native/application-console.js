// @ts-check
"use strict";

const disconnected = new WeakSet();

/** @this {NodeJS.WriteStream} @param {NodeJS.ErrnoException} error */
function onOutputError(error) {
    if (error?.code === "EPIPE" && error.syscall === "write") {
        disconnected.add(this);
        return;
    }
    // Leave other errors to existing listeners or Node's usual fatal path.
    if (this.listenerCount("error") === 1) throw error;
}

/**
 * Node also writes its own warnings to stderr. A launcher may close its
 * inherited pipes long before pending writes or the last warning settle.
 * On Windows even an inherited WriteStream reporting isTTY can lose its
 * reader. Check the write error itself, not the terminal classification.
 * @param {Pick<NodeJS.Process,"stdout"|"stderr"|"once"|"removeListener">} runtime
 */
function watchMainOutput(runtime) {
    const pipes = [...new Set([runtime.stdout, runtime.stderr])].filter(
        (stream) => stream && !stream.listeners("error").includes(onOutputError)
    );
    for (const stream of pipes) stream.prependListener("error", onOutputError);
    function dispose() {
        runtime.removeListener("exit", dispose);
        for (const stream of pipes) stream.removeListener("error", onOutputError);
    }
    if (pipes.length) runtime.once("exit", dispose);
    return dispose;
}

/** @typedef {Pick<Console,"info"|"warn"|"error"|"debug">} ApplicationConsole */
/**
 * @param {ApplicationConsole} terminal
 * @param {Pick<NodeJS.Process,"stdout"|"stderr">} [streams]
 * @returns {ApplicationConsole}
 */
function createApplicationConsole(terminal, streams) {
    /** @type {Set<"stdout"|"stderr">} */
    const broken = new Set();
    /** @param {keyof ApplicationConsole} method @param {...unknown} values */
    function print(method, ...values) {
        const side = method === "warn" || method === "error" ? "stderr" : "stdout";
        if (broken.has(side) || (streams && disconnected.has(streams[side]))) return;
        try {
            return terminal[method](...values);
        } catch (error) {
            if (
                !(error && typeof error === "object" && "code" in error && error.code === "EPIPE") ||
                ("syscall" in error && error.syscall !== "write")
            )
                throw error;
            broken.add(side);
        }
    }
    return {
        info: (...values) => print("info", ...values),
        debug: (...values) => print("debug", ...values),
        warn: (...values) => print("warn", ...values),
        error: (...values) => print("error", ...values)
    };
}

// Stop repeated application writes while leaving Node's warnings,
// global.console and the process exception policy intact.
const applicationConsole = createApplicationConsole(console, process);
module.exports = { applicationConsole, createApplicationConsole, watchMainOutput };
