// @ts-check
"use strict";
/**
 * @typedef {{
 *     confData: Record<string, unknown>;
 *     clashPath: string;
 *     homeState: { proxyBusy?: boolean };
 *     homeOperations: {
 *         runProxyOperation: (name: string, action: () => Promise<boolean>) => Promise<boolean>;
 *         setServiceOperation: (value: string) => void;
 *         stopForProfileDirectory: (config: Record<string, unknown>) => Promise<boolean>;
 *         handlerRestartClash: () => Promise<unknown>;
 *         restoreSystemProxy: (config: Record<string, unknown>) => Promise<unknown>;
 *         setDirectoryRecoveryExit?: (action: () => Promise<boolean>) => unknown;
 *     };
 * }} DirectoryView
 */
/**
 * @typedef {{
 *     client: {
 *         isBusy: () => boolean;
 *         prepare: (
 *             directory: string,
 *             reset: boolean,
 *         ) => Promise<{ unchanged?: boolean; token?: string }>;
 *         commit: (token: string) => Promise<unknown>;
 *         cancel: (token: string) => Promise<unknown>;
 *     };
 *     path: { join: (...parts: string[]) => string };
 *     confirmDirectory: (directory: string) => Promise<boolean>;
 *     showBusy: () => Promise<unknown>;
 *     showFailure: (reason: "busy" | "failed") => Promise<unknown>;
 *     confirmRecoveryExit: (code: string) => Promise<boolean>;
 *     quit: () => Promise<unknown>;
 * }} DirectoryDependencies
 */

/** Owns the directory restart transaction and recovery from uncertain saved state. */
class SettingsDirectoryWorkflow {
    #pending = false;
    #retired = false;
    #epoch = 0;
    #recoveryCode = "";
    #quitting = false;
    /** @type {Promise<boolean>|undefined} */ #exitDialog;
    /** @param {DirectoryView} view @param {DirectoryDependencies} dependencies */
    constructor(view, dependencies) {
        this.view = view;
        this.dependencies = dependencies;
    }
    resume() {
        this.#retired = false;
    }
    retire() {
        this.#retired = true;
        this.#epoch++;
    }
    /** @param {unknown} error */
    #code(error) {
        return error && typeof error === "object" && "code" in error ? String(error.code) : "";
    }
    /** @param {string} directory @param {boolean} [reset] @param {boolean} [confirmed] */
    async restart(directory, reset = false, confirmed = false) {
        if (this.#recoveryCode) return this.offerRecoveryExit();
        if (this.#retired || this.#pending || this.view.homeState.proxyBusy) return false;
        this.#pending = true;
        const epoch = this.#epoch,
            { client, path, showBusy, confirmDirectory } = this.dependencies;
        try {
            if (client.isBusy()) {
                await showBusy();
                return false;
            }
            if (!confirmed && !(await confirmDirectory(directory.trim() || path.join(this.view.clashPath, "profiles"))))
                return false;
            if (this.#retired || epoch !== this.#epoch || this.view.homeState.proxyBusy) return false;
            return await this.view.homeOperations.runProxyOperation("core", async () => {
                const home = this.view.homeOperations;
                let token,
                    stopped = false,
                    systemProxyStopped = false;
                try {
                    const prepared = await client.prepare(directory, reset);
                    if (prepared.unchanged) return true;
                    token = prepared.token;
                    if (!token) throw Error("Missing directory restart token");
                    if (this.#retired || epoch !== this.#epoch) {
                        await client.cancel(token);
                        return false;
                    }
                    home.setServiceOperation("restarting");
                    stopped = true;
                    systemProxyStopped = await home.stopForProfileDirectory(this.view.confData);
                    await client.commit(token);
                    return true;
                } catch (error) {
                    const code = this.#code(error);
                    if (code === "CFW_PROFILE_DIRECTORY_ROLLBACK_FAILED") {
                        // Neither renderer nor host may write against unknown disk
                        // state. Keep both barriers and offer a repeatable safe exit.
                        this.#recoveryCode = code;
                        home.setServiceOperation("recovery");
                        home.setDirectoryRecoveryExit?.(() => this.offerRecoveryExit());
                        await this.offerRecoveryExit();
                        return false;
                    }
                    if (token)
                        await client.cancel(token).catch(() => {
                            /* Host rejection may already have retired the preparation. */
                        });
                    home.setServiceOperation("");
                    if (stopped) await home.handlerRestartClash();
                    if (systemProxyStopped) await home.restoreSystemProxy(this.view.confData);
                    await this.dependencies.showFailure(code === "CFW_PROFILE_ACTIVITY_BUSY" ? "busy" : "failed");
                    return false;
                }
            });
        } finally {
            this.#pending = false;
        }
    }
    offerRecoveryExit() {
        if (!this.#recoveryCode) return Promise.resolve(false);
        if (this.#quitting) return Promise.resolve(true);
        if (this.#exitDialog) return this.#exitDialog;
        const pending = this.#confirmExit();
        this.#exitDialog = pending;
        void pending.finally(() => {
            if (this.#exitDialog === pending) this.#exitDialog = undefined;
        });
        return pending;
    }
    async #confirmExit() {
        try {
            if (!(await this.dependencies.confirmRecoveryExit(this.#recoveryCode))) return false;
            this.#quitting = true;
            await this.dependencies.quit();
            return true;
        } catch (_dismissed) {
            this.#quitting = false;
            return false;
        }
    }
}
module.exports = { SettingsDirectoryWorkflow };
