// @ts-check
"use strict";
const { execFile } = require("node:child_process");
/** @typedef {{platform:string,execute:(file:string,args:string[],options:{encoding:"utf8",timeout:number})=>Promise<string>,environment:NodeJS.ProcessEnv}} ShellPathDependencies */
/** Restores the launch environment before any windows or child cores exist. */
class LoginShellPath {
    /** @param {ShellPathDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
    }
    async apply() {
        const { platform, execute, environment } = this.dependencies;
        if (platform !== "darwin") return;
        for (const shell of ["/bin/zsh", "/bin/bash"]) {
            try {
                // Core creation awaits this result while Electron continues serving events.
                const value = (
                    await execute(shell, ["-ilc", 'printf %s "$PATH"'], {
                        encoding: "utf8",
                        timeout: 5000
                    })
                ).trim();
                if (value) {
                    environment.PATH = value;
                    return;
                }
            } catch (_error) {
                /* An unavailable login shell falls back to fixed paths. */
            }
        }
        environment.PATH = ["./node_modules/.bin", "/opt/homebrew/bin", "/usr/local/bin", environment.PATH || ""]
            .filter(Boolean)
            .join(":");
    }
}
/** @param {string} [platform] */
function fixShellPath(platform = process.platform) {
    return new LoginShellPath({
        platform,
        environment: process.env,
        execute: (file, args, options) =>
            new Promise((resolve, reject) => {
                const child = execFile(file, args, options, (error, output) =>
                    error ? reject(error) : resolve(output)
                );
                child.stdin?.end();
            })
    }).apply();
}
module.exports = fixShellPath;
module.exports.LoginShellPath = LoginShellPath;
