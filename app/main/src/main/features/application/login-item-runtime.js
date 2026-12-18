// @ts-check
"use strict";

const { writeAtomicAsync } = require("../../../shared/core/storage/atomic-file");
/** @typedef {{platform?:NodeJS.Platform,app:{getVersion:()=>string,getPath:(name:'exe'|'home')=>string,setLoginItemSettings:(options:{openAtLogin:boolean})=>unknown},fs:typeof import('node:fs'),path:typeof import('node:path')}} LoginItemDependencies */

/** Encodes saved executable metadata according to the desktop entry Exec grammar. */
class AutostartEntryPolicy {
    /** @param {string} executable @param {string} version */
    content(executable, version) {
        if (/[\x00-\x1f]/.test(executable) || /[\r\n]/.test(version)) throw Error("Invalid autostart metadata");
        const escaped = Array.from(executable, (character) =>
            character === "%" ? "%%" : ["\\", '"', "`", "$"].includes(character) ? `\\${character}` : character
        ).join("");
        return `[Desktop Entry]\nType=Application\nVersion=${version}\nName=Clash for Windows\nComment=Clash for Windows startup script\nExec="${escaped}"\nStartupNotify=false\nTerminal=false\n`;
    }
}

/** Serializes durable Linux autostart changes without blocking the main thread. */
class LoginItemRuntime {
    #dependencies;
    #policy = new AutostartEntryPolicy();
    /** @type {Promise<unknown>} */
    #tail = Promise.resolve();
    /** @param {LoginItemDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }
    /** @param {boolean} enabled */
    set(enabled) {
        const { app, fs, path, platform = process.platform } = this.#dependencies;
        if (platform !== "linux") return Promise.resolve(app.setLoginItemSettings({ openAtLogin: enabled }));
        const directory = path.join(app.getPath("home"), ".config", "autostart"),
            file = path.join(directory, "cfw.desktop");
        const content = this.#policy.content(app.getPath("exe"), app.getVersion());
        const result = this.#tail.then(async () => {
            if (enabled) {
                await fs.promises.mkdir(directory, { recursive: true });
                await writeAtomicAsync({ fs, path, file, content });
            } else {
                try {
                    await fs.promises.unlink(file);
                } catch (error) {
                    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
                }
            }
        });
        this.#tail = result.catch(() => {
            /* Failed writes are returned to the caller; later choices remain retryable. */
        });
        return result;
    }
}
/** @param {LoginItemDependencies} dependencies */
function createLoginItemRuntime(dependencies) {
    const runtime = new LoginItemRuntime(dependencies);
    return runtime.set.bind(runtime);
}
module.exports = { LoginItemRuntime, AutostartEntryPolicy, createLoginItemRuntime };
