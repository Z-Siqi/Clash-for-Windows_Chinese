// @ts-check
"use strict";

const { sleep: delay } = require("../../../shared/core/time/delay");

const { posixServiceDirectory, buildPosixServiceInstall } = require("./install-posix-service");
const { WindowsServiceInstaller } = require("./windows-service-installer");

const SERVICE_STATUS = Object.freeze({
    Active: Symbol("Active"),
    Inactive: Symbol("Inactive"),
    NonExistent: Symbol("NonExistent"),
    Unknown: Symbol("Unknown")
});

const DARWIN_PLIST = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "https://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
    <dict>
        <key>Label</key>
        <string>com.lbyczf.cfw.helper</string>
        <key>Program</key>
        <string>helperPath</string>
        <key>RunAtLoad</key>
        <true/>
        <key>KeepAlive</key>
        <true/>
        <key>HardResourceLimits</key>
        <dict><key>NumberOfFiles</key><integer>10240</integer></dict>
        <key>SoftResourceLimits</key>
        <dict><key>NumberOfFiles</key><integer>10240</integer></dict>
    </dict>
</plist>`;

const LINUX_SERVICE = `[Unit]
Description=Clash core service created by Clash for Windows
After=network-online.target nftables.service iptables.service

[Service]
Type=simple
ExecStart=helperPath
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target`;

/**
 * @typedef {object} ServiceModeDependencies
 * @property {typeof import("node:fs")} fs
 * @property {typeof import("node:path")} path
 * @property {NodeJS.Platform} platform
 * @property {string} arch
 * @property {string} [programFiles]
 * @property {()=>string} getFilesPath
 * @property {()=>string} getClashPath
 * @property {(file:string)=>Promise<string>} hashFile
 * @property {()=>Promise<{file:string}>} prepareCredentials
 * @property {import("../../core/native/sudo-prompt-compat").ElevationExec} sudoExec
 * @property {Pick<import("../../core/network/clash-service-api").ClashServiceApi,"ping"|"getCoreStatus"> & Partial<Pick<import("../../core/network/clash-service-api").ClashServiceApi,"shutdown"|"shutdownLegacy"|"stop">>} serviceApi
 * @property {{install:(method?:number)=>Promise<unknown>,update:()=>Promise<unknown>,uninstall:()=>Promise<unknown>}} [adminActions]
 * @property {()=>number} [now]
 * @property {(milliseconds:number)=>Promise<unknown>} [sleep]
 */
/**
 * @typedef {ServiceModeDependencies & {programFiles:string,now:()=>number,sleep:(milliseconds:number)=>Promise<unknown>,
 * io:typeof import("node:fs").promises,exists:(file:string)=>Promise<boolean>,sourceDirectory:()=>string,
 * installedBinary:()=>string,elevated:(command:string)=>Promise<string>,
 * posixInstallCommand:(file:string,content:string)=>Promise<string>}} ServiceContext
 */
/** @param {unknown} error */
function serviceErrorCode(error) {
    return typeof error === "object" && error !== null && "code" in error && typeof error.code === "string"
        ? error.code
        : "";
}
/** @param {unknown} error */
function serviceErrorStatus(error) {
    return typeof error === "object" &&
        error !== null &&
        "response" in error &&
        typeof error.response === "object" &&
        error.response !== null &&
        "status" in error.response
        ? error.response.status
        : undefined;
}

class ServiceModeManager {
    #dependencies;
    #windows;
    /** @param {ServiceModeDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = {
            programFiles: "C:\\Program Files",
            now: () => require("perf_hooks").performance.now(),
            sleep: delay,
            ...dependencies
        };
        this.#windows = new WindowsServiceInstaller(this.context());
    }
    /** @returns {ServiceContext} */
    context() {
        const dependencies = this.#dependencies;
        return {
            ...dependencies,
            io: dependencies.fs.promises,
            exists: this.exists.bind(this),
            sourceDirectory: this.sourceDirectory.bind(this),
            installedBinary: this.installedBinary.bind(this),
            elevated: this.elevated.bind(this),
            posixInstallCommand: this.posixInstallCommand.bind(this)
        };
    }
    /** @param {string} file */
    async exists(file) {
        try {
            await this.#dependencies.fs.promises.access(file);
            return true;
        } catch (error) {
            if (["ENOENT", "ENOTDIR"].includes(serviceErrorCode(error))) return false;
            throw error;
        }
    }
    /** @param {string} command @returns {Promise<string>} */
    elevated(command) {
        const { platform, sudoExec } = this.#dependencies;
        return new Promise((resolve, reject) =>
            sudoExec(
                command,
                { name: platform === "win32" ? "ClashforWindows" : "Clash for Windows" },
                (error, stdout, stderr) =>
                    error
                        ? reject(new Error("Service Mode administrator operation failed"))
                        : resolve(stdout ? stdout.toString() : stderr ? stderr.toString() : "")
            )
        );
    }
    get status() {
        return SERVICE_STATUS;
    }

    sourceDirectory() {
        const { platform, arch, path, getFilesPath } = this.context();
        /** @type {Record<string,Record<string,string>>} */
        const targets = {
            darwin: { x64: "darwin/x64/service", arm64: "darwin/arm64/service" },
            linux: { x64: "linux/x64/service", arm64: "linux/arm64/service" },
            win32: { x64: "win/x64/service", arm64: "win/arm64/service" }
        };
        const relative = targets[platform]?.[arch];
        if (!relative) throw Error("Unsupported Service Mode target");
        return path.join(getFilesPath(), relative);
    }
    installedBinary() {
        const { platform, path } = this.context();
        return path.join(posixServiceDirectory(platform), "clash-core-service");
    }
    async commonNeedUpdate() {
        const { platform, path, getClashPath, hashFile, exists, sourceDirectory, installedBinary } = this.context();
        const target = installedBinary();
        if (!(await exists(target))) return await exists(path.join(getClashPath(), "service"));
        if (!(await exists(path.join(posixServiceDirectory(platform), "service-config.json")))) return true;
        const names =
            platform === "linux" || platform === "darwin"
                ? ["clash-core-service", "core-hashes.json"]
                : ["clash-core-service"];
        for (const name of names) {
            const installed = path.join(posixServiceDirectory(platform), name);
            const source = path.join(sourceDirectory(), name);
            if (
                !(await exists(installed)) ||
                ((await exists(source)) && (await hashFile(installed)) !== (await hashFile(source)))
            )
                return true;
        }
        return false;
    }
    /** @param {string} serviceFile @param {string} serviceContent */
    async posixInstallCommand(serviceFile, serviceContent) {
        const { platform, path, prepareCredentials, io, sourceDirectory } = this.context();
        const source = sourceDirectory();
        const destination = posixServiceDirectory(platform);
        const { file } = await prepareCredentials();
        const manifest = JSON.parse(await io.readFile(path.join(source, "core-hashes.json"), "utf8"));
        return buildPosixServiceInstall({
            platform,
            path,
            source,
            destination,
            credentialFile: file,
            manifest,
            serviceFile,
            serviceContent
        });
    }
    async isInstalled() {
        return this.#dependencies.platform === "win32"
            ? this.#windows.isInstalled()
            : this.exists(this.installedBinary());
    }
    async needUpdate() {
        return this.#dependencies.platform === "win32" ? this.#windows.needUpdate() : this.commonNeedUpdate();
    }
    async statusService() {
        if (!(await this.isInstalled()))
            return this.#dependencies.platform === "win32" ? SERVICE_STATUS.NonExistent : SERVICE_STATUS.Inactive;
        for (let attempt = 0; attempt < (this.#dependencies.platform === "win32" ? 3 : 1); attempt++) {
            try {
                return (await this.#dependencies.serviceApi.ping(400)).status === 200
                    ? SERVICE_STATUS.Active
                    : SERVICE_STATUS.Inactive;
            } catch (_error) {
                // A temporarily busy helper may still become reachable within this bounded probe.
            }
            if (attempt < 2) await this.#dependencies.sleep(100);
        }
        return SERVICE_STATUS.Unknown;
    }
    /** @param {number} [method] */
    async installService(method) {
        if (this.#dependencies.adminActions) return this.#dependencies.adminActions.install(method);
        if (this.#dependencies.platform === "win32") return this.#windows.installService(method);
        if (await this.isInstalled()) {
            if (!(await this.needUpdate())) {
                try {
                    if ((await this.#dependencies.serviceApi.ping(500)).status === 200) return;
                } catch (_error) {
                    /* A deliberate update owns installation repair. */
                }
            }
            const error = Object.assign(new Error("Service Mode is installed; retry management or choose Update"), {
                code: "CFW_SERVICE_REPAIR_REQUIRED"
            });
            throw error;
        }
        return this.installPosix();
    }
    async updateService() {
        if (this.#dependencies.adminActions) return this.#dependencies.adminActions.update();
        if (this.#dependencies.platform === "win32") return this.#windows.updateService();
        return this.installPosix();
    }
    async uninstallService() {
        if (this.#dependencies.adminActions) return this.#dependencies.adminActions.uninstall();
        if (this.#dependencies.platform === "win32") return this.#windows.uninstallService();
        if (this.#dependencies.platform === "darwin")
            return this.elevated(
                "launchctl unload /Library/LaunchDaemons/com.lbyczf.cfw.helper.plist; rm -f /Library/LaunchDaemons/com.lbyczf.cfw.helper.plist"
            );
        return this.elevated(
            "systemctl stop clash-core-service; systemctl disable clash-core-service; rm -f /usr/lib/systemd/system/clash-core-service.service; systemctl daemon-reload"
        );
    }
    async installPosix() {
        if (this.#dependencies.platform === "darwin") {
            const plist = "/Library/LaunchDaemons/com.lbyczf.cfw.helper.plist";
            const command = await this.posixInstallCommand(
                plist,
                DARWIN_PLIST.replace("helperPath", this.installedBinary())
            );
            return this.elevated(
                `launchctl unload ${plist} 2>/dev/null || true; ${command}; launchctl load -w ${plist}`
            );
        }
        const unit = "/usr/lib/systemd/system/clash-core-service.service";
        const command = await this.posixInstallCommand(
            unit,
            LINUX_SERVICE.replace("helperPath", this.installedBinary())
        );
        return this.elevated(
            `systemctl stop clash-core-service 2>/dev/null || true; ${command}; systemctl daemon-reload; systemctl enable clash-core-service; systemctl start clash-core-service`
        );
    }

    async inspect() {
        const installed = await this.isInstalled();
        if (!installed)
            return { installed: false, reachable: false, managed: false, reason: "CFW_SERVICE_NOT_INSTALLED" };
        try {
            await this.#dependencies.serviceApi.ping(500);
            let status;
            try {
                status = await this.#dependencies.serviceApi.getCoreStatus({ extended: true });
            } catch (error) {
                if (this.#dependencies.platform !== "win32" && serviceErrorStatus(error) === 404) {
                    return { installed: true, reachable: true, managed: false, reason: "" };
                }
                throw error;
            }
            return { installed: true, reachable: true, managed: status.running === true, reason: "" };
        } catch (error) {
            const code = serviceErrorCode(error);
            const reason =
                serviceErrorStatus(error) === 403
                    ? "CFW_SERVICE_AUTH_FAILED"
                    : ["CFW_SERVICE_UPDATE_REQUIRED", "CFW_SERVICE_CREDENTIALS_MISSING"].includes(code)
                      ? code
                      : "CFW_SERVICE_UNAVAILABLE";
            return { installed: true, reachable: false, managed: false, reason };
        }
    }
}

/** @param {ServiceModeDependencies} dependencies */
function createServiceModeManager(dependencies) {
    return new ServiceModeManager(dependencies);
}

module.exports = { SERVICE_STATUS, ServiceModeManager, createServiceModeManager };
