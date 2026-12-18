// @ts-check
"use strict";

const { execFileAsync } = require("../../core/process/commands");

/**
 * @typedef {{
 *     platform: string;
 *     arch?: string;
 *     childProcess: import("../../core/process/commands").CommandProcess;
 *     path: typeof import("node:path");
 *     filesPath: string;
 *     runMacCommand: (args: string[]) => Promise<false | { success: boolean; output?: unknown }>;
 *     parseBypass: (source: string) => unknown;
 *     defaultBypass?: string[];
 *     logger?: Pick<Console, "info" | "error">;
 * }} ProxyDependencies
 */
/** @typedef {{enabled:boolean,settings?:Record<string,unknown>,mixedPort:number|null|undefined,innerServerPort:number|null|undefined}} ProxyRequest */
class SystemProxyRuntime {
    /** @param {ProxyDependencies} dependencies */
    constructor({
        platform,
        arch = process.arch,
        childProcess,
        path,
        filesPath,
        runMacCommand,
        parseBypass,
        defaultBypass = [],
        logger = console
    }) {
        this.platform = platform;
        this.arch = arch;
        this.childProcess = childProcess;
        this.path = path;
        this.filesPath = filesPath;
        this.runMacCommand = runMacCommand;
        this.parseBypass = parseBypass;
        this.defaultBypass = defaultBypass;
        this.logger = logger;
        this.defaultHost = "127.0.0.1";
    }
    /** @param {ProxyRequest} request */
    async set({ enabled, settings = {}, mixedPort, innerServerPort }) {
        this.logger.info("set system proxy to", enabled);
        if (!mixedPort) return false;

        let bypass = this.defaultBypass;
        if (settings.bypassText) {
            try {
                if (typeof settings.bypassText !== "string") throw new Error("Invalid bypass settings");
                const parsed = this.parseBypass(settings.bypassText);
                bypass =
                    parsed && typeof parsed === "object" && "bypass" in parsed && Array.isArray(parsed.bypass)
                        ? parsed.bypass
                        : [];
            } catch (_error) {
                bypass = [];
            }
        }
        const host = settings.staticSystemProxyHost || this.defaultHost;

        try {
            if (this.platform === "darwin") {
                const proxyArgs = enabled
                    ? [
                          "-http",
                          `${host}:${mixedPort}`,
                          "-https",
                          `${host}:${mixedPort}`,
                          "-socks",
                          `${host}:${mixedPort}`
                      ]
                    : ["-stop"];
                const proxyResult = await this.runMacCommand(proxyArgs);
                if (!proxyResult || !proxyResult.success) return false;
                const bypassResult = await this.runMacCommand(["-bypass", bypass.join(",")]);
                return Boolean(bypassResult && bypassResult.success);
            }

            if (this.platform === "win32") {
                const type = settings.systemProxyTypeIndex || 0;
                const args = ["set", "1"];
                if (enabled && type === 0) {
                    const address = `${host}:${mixedPort}`;
                    const proxy = settings.specifyHttpProxyProtocol
                        ? `http=http://${address};https=http://${address}`
                        : address;
                    args.splice(0, args.length, "global", proxy, bypass.join(";"));
                } else if (enabled && type === 1) {
                    args.splice(0, args.length, "pac", `http://${host}:${innerServerPort}/pac?t=${Date.now()}`);
                }
                await execFileAsync(
                    this.childProcess,
                    this.path.join(this.filesPath, "win", "common", "sysproxy.exe"),
                    args,
                    {
                        cwd: this.path.join(this.filesPath, "win", "common"),
                        windowsHide: true
                    }
                );
                return true;
            }
        } catch (error) {
            this.reportFailure(error);
        }
        return false;
    }
    /** @param {unknown} error */
    reportFailure(error) {
        const errorCode = error && typeof error === "object" && "code" in error ? String(error.code) : "";
        const code = ["ENOENT", "EACCES", "EPERM", "ETIMEDOUT"].includes(errorCode)
            ? errorCode
            : "CFW_SYSTEM_PROXY_FAILED";
        this.logger.error("System proxy operation failed", { code });
    }
    async getStatus() {
        try {
            if (this.platform === "darwin") {
                const binaryFolder = this.path.join(this.filesPath, "darwin", this.arch === "arm64" ? "arm64" : "x64");
                const output = await execFileAsync(
                    this.childProcess,
                    this.path.join(binaryFolder, "sysproxy"),
                    ["-show"],
                    { cwd: binaryFolder }
                );
                return /socks=/.test(String(output));
            }
            if (this.platform === "win32") {
                const folder = this.path.join(this.filesPath, "win", "common");
                const output = await execFileAsync(
                    this.childProcess,
                    this.path.join(folder, "sysproxy.exe"),
                    ["query"],
                    { cwd: folder }
                );
                return ["3", "5"].includes(String(output)[0]);
            }
        } catch (error) {
            this.reportFailure(error);
        }
        return false;
    }
}

/** @param {ProxyDependencies} dependencies */
function createSystemProxyRuntime(dependencies) {
    return new SystemProxyRuntime(dependencies);
}

module.exports = { SystemProxyRuntime, createSystemProxyRuntime };
