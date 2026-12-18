// @ts-check
"use strict";

// Network tools can stall while Windows removes an adapter. Every invocation
// is bounded without blocking Electron's main event loop.
const defaults = Object.freeze({ windowsHide: true, timeout: 5000, maxBuffer: 1048576 });
/** @typedef {Partial<Pick<typeof import("node:child_process"),"execFile">> & {exec?:(command:string,options:object,callback:(error:unknown,stdout:string)=>void)=>unknown}} CommandProcess */
class CommandRunner {
    /** @param {CommandProcess} childProcess */
    constructor(childProcess) {
        this.childProcess = childProcess;
    }
    /** @param {string} file @param {string[]} args @param {import("node:child_process").ExecFileOptions} [options] @returns {Promise<string>} */
    execute(file, args, options = {}) {
        return new Promise((resolve, reject) => {
            if (!this.childProcess.execFile) throw Error("execFile is unavailable");
            this.childProcess.execFile(file, args, { ...defaults, ...options }, (error, stdout) =>
                error ? reject(error) : resolve(String(stdout || ""))
            );
        });
    }
    /** @param {string} command @param {import("node:child_process").ExecOptions} [options] @returns {Promise<string>} */
    shell(command, options = {}) {
        return new Promise((resolve, reject) => {
            if (!this.childProcess.exec) throw Error("exec is unavailable");
            this.childProcess.exec(command, { ...defaults, ...options }, (error, stdout) =>
                error ? reject(error) : resolve(String(stdout || ""))
            );
        });
    }
}
/** @param {CommandProcess} childProcess @param {string} file @param {string[]} args @param {import("node:child_process").ExecFileOptions} [options] */
function execFileAsync(childProcess, file, args, options) {
    return new CommandRunner(childProcess).execute(file, args, options);
}
/** @param {CommandProcess} childProcess @param {string} command @param {import("node:child_process").ExecOptions} [options] */
function execAsync(childProcess, command, options) {
    return new CommandRunner(childProcess).shell(command, options);
}
module.exports = { CommandRunner, execFileAsync, execAsync };
