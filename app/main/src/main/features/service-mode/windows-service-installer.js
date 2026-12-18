// @ts-check
"use strict";

const { windowsServiceDirectory } = require("../../core/native/windows-service-paths");
/** @typedef {import("./service-mode-manager").ServiceContext} ServiceContext */
/** @typedef {Pick<ServiceContext,"path"|"programFiles"|"getClashPath"|"io"|"exists"|"sourceDirectory"|"elevated"|"serviceApi"|"hashFile"|"prepareCredentials"|"now"|"sleep">} WindowsDependencies */
/**
 * @typedef {WindowsDependencies & {installedDir:string,installedScript:string,installedManifest:string,installedLauncher:string,
 * scheduledTaskConfig:string,winswBinary:string,legacyDirectory:()=>string,installedPathIsDirectory:()=>Promise<boolean>,
 * runCommands:(base:string,commands:ServiceCommand[],options?:CommandOptions)=>Promise<string>,
 * runScheduledTasks:(commands:ServiceCommand[],options?:CommandOptions)=>Promise<string>,
 * legacyExists:()=>Promise<boolean>,stopWindowsHelper:()=>Promise<void>,uninstallService:()=>Promise<void>,
 * needUpdate:()=>Promise<boolean>,isInstalled:()=>Promise<boolean>,
 * installService:(method?:number,options?:{replace?:boolean})=>Promise<void>,waitForWindowsHelper:()=>Promise<void>}} WindowsContext
 * @typedef {{cmd:string,options?:string[]}} ServiceCommand
 * @typedef {{runBefore?:string,runAfter?:string}} CommandOptions
 */
class WindowsServiceInstaller {
    #dependencies;
    /** @type {WindowsContext|undefined} */
    #context;
    /** @param {WindowsDependencies} dependencies */
    constructor(dependencies) {
        const {
            path,
            programFiles,
            getClashPath,
            io,
            exists,
            sourceDirectory,
            elevated,
            serviceApi,
            hashFile,
            prepareCredentials,
            now,
            sleep
        } = dependencies;
        this.#dependencies = {
            path,
            programFiles,
            getClashPath,
            io,
            exists,
            sourceDirectory,
            elevated,
            serviceApi,
            hashFile,
            prepareCredentials,
            now,
            sleep
        };
    }
    /** @returns {WindowsContext} */
    context() {
        return (this.#context ||= this.#createContext());
    }
    /** @returns {WindowsContext} */
    #createContext() {
        const { path, programFiles } = this.#dependencies;
        const installedDir = windowsServiceDirectory(path, programFiles);
        const installedScript = path.join(installedDir, "clash-core-service.ps1");
        const installedManifest = path.join(installedDir, "core-hashes.json");
        const installedLauncher = path.join(installedDir, "clash-core-service.cmd");
        const scheduledTaskConfig = path.join(installedDir, "schtasks.xml");
        const winswBinary = path.join(installedDir, "service.exe");
        return {
            ...this.#dependencies,
            installedDir,
            installedScript,
            installedManifest,
            installedLauncher,
            scheduledTaskConfig,
            winswBinary,
            legacyDirectory: this.legacyDirectory.bind(this),
            installedPathIsDirectory: this.installedPathIsDirectory.bind(this),
            runCommands: this.runCommands.bind(this),
            runScheduledTasks: this.runScheduledTasks.bind(this),
            legacyExists: this.legacyExists.bind(this),
            stopWindowsHelper: this.stopWindowsHelper.bind(this),
            uninstallService: this.uninstallService.bind(this),
            needUpdate: this.needUpdate.bind(this),
            isInstalled: this.isInstalled.bind(this),
            installService: this.install.bind(this),
            waitForWindowsHelper: this.waitForWindowsHelper.bind(this)
        };
    }
    legacyDirectory() {
        const { path, getClashPath } = this.context();
        return path.join(getClashPath(), "service");
    }
    async installedPathIsDirectory() {
        const { io, exists, installedDir } = this.context();
        return (await exists(installedDir)) && (await io.lstat(installedDir)).isDirectory();
    }
    /** @param {string} base @param {ServiceCommand[]} commands @param {CommandOptions} [options] */
    runCommands(base, commands, { runBefore = "", runAfter = "" } = {}) {
        const { path, elevated } = this.context();
        const body = commands
            .map(({ cmd, options = [] }) => `"${path.join(base, "service.exe")}" ${cmd} ${options.join(" ")}`)
            .join(" && ");
        return elevated([runBefore, body, runAfter].filter(Boolean).join(" && "));
    }
    /** @param {ServiceCommand[]} commands @param {CommandOptions} [options] */
    runScheduledTasks(commands, options = {}) {
        const { elevated } = this.context();
        const body = commands
            .map((command) => `schtasks /${command.cmd} /tn "Clash Core Service" ${(command.options || []).join(" ")}`)
            .join(" && ");
        return elevated(
            [options.runBefore, body].filter(Boolean).join(" && ") + (options.runAfter ? ` && ${options.runAfter}` : "")
        );
    }
    async legacyExists() {
        const { path, exists, legacyDirectory } = this.context();
        const legacyDir = legacyDirectory();
        return (
            (await exists(legacyDir)) &&
            (await exists(path.join(legacyDir, "service.yml"))) &&
            (await exists(path.join(legacyDir, "service.exe")))
        );
    }
    async stopWindowsHelper() {
        const { serviceApi } = this.context();
        let helperStopped = false;
        if (serviceApi.shutdown) {
            try {
                await serviceApi.shutdown();
                helperStopped = true;
            } catch (_error) {
                /* Older helpers lack shutdown; try the legacy stop protocol below. */
            }
        }
        // Older helpers do not expose /shutdown. Stop their managed core
        // before removing the service so it cannot survive the app reload.
        if (!helperStopped && serviceApi.shutdownLegacy) {
            try {
                helperStopped = await serviceApi.shutdownLegacy();
            } catch (_error) {
                /* A failed legacy shutdown falls back to stopping the managed core below. */
            }
        }
        if (!helperStopped && serviceApi.stop)
            await serviceApi.stop().catch(() => {
                /* The service can already be stopped; service removal remains the next cleanup step. */
            });
    }
    async uninstallService() {
        const {
            path,
            getClashPath,
            io,
            exists,
            sourceDirectory,
            elevated,
            installedDir,
            legacyDirectory,
            scheduledTaskConfig,
            winswBinary,
            installedPathIsDirectory,
            runCommands,
            legacyExists,
            stopWindowsHelper
        } = this.context();
        if ((await legacyExists()) || (await exists(installedDir))) await stopWindowsHelper();
        if (await legacyExists()) {
            const legacyDir = legacyDirectory();
            // Never elevate a WinSW executable from a user-writable profile.
            // Service identity is fixed; retire only its marker as the user.
            await elevated('sc.exe stop "Clash Core Service" >nul 2>&1 & sc.exe delete "Clash Core Service"');
            const home = await io.realpath(getClashPath());
            if ((await io.realpath(legacyDir)) !== path.join(home, "service"))
                throw new Error("Legacy service directory is redirected");
            await io.unlink(path.join(legacyDir, "service.yml"));
            return;
        }
        if ((await exists(installedDir)) && !(await installedPathIsDirectory())) {
            await elevated(
                `schtasks /end /tn "Clash Core Service" 2>nul & ` +
                    `schtasks /delete /tn "Clash Core Service" /F 2>nul & ` +
                    `del /F /Q "${installedDir}"`
            );
            return;
        }
        const source = sourceDirectory();
        if ((await exists(scheduledTaskConfig)) || !(await exists(winswBinary))) {
            // /shutdown normally ends the task before elevation. Keep task
            // deletion unconditional when `schtasks /end` reports that it
            // is no longer running.
            await elevated(
                `schtasks /end /tn "Clash Core Service" >nul 2>&1 & ` +
                    `schtasks /delete /tn "Clash Core Service" /F >nul 2>&1 & ` +
                    "ping 127.0.0.1 -n 2 >nul & " +
                    `rmdir "${installedDir}" /s /q`
            );
            return;
        }
        await runCommands(installedDir, [{ cmd: "stop" }, { cmd: "uninstall" }], {
            runBefore: `copy "${path.join(source, "../../common/service.yml")}" "${installedDir}" /Y `,
            runAfter: `timeout /t 2 & rmdir "${installedDir}" /s /q`
        });
    }
    async needUpdate() {
        const {
            path,
            hashFile,
            exists,
            sourceDirectory,
            installedDir,
            installedScript,
            installedManifest,
            installedLauncher,
            scheduledTaskConfig,
            legacyExists
        } = this.context();
        if (await legacyExists()) return true;
        const source = sourceDirectory();
        const currentScript = path.join(source, "../../common/clash-core-service.ps1");
        const currentManifest = path.join(source, "core-hashes.json");
        const currentTask = path.join(source, "../../common/schtasks.xml");
        if (
            !(await exists(installedScript)) ||
            !(await exists(installedManifest)) ||
            !(await exists(installedLauncher)) ||
            !(await exists(path.join(installedDir, "service-config.json")))
        ) {
            return await exists(installedDir);
        }
        return (
            ((await exists(currentScript)) && (await hashFile(installedScript)) !== (await hashFile(currentScript))) ||
            ((await exists(currentManifest)) &&
                (await hashFile(installedManifest)) !== (await hashFile(currentManifest))) ||
            ((await exists(scheduledTaskConfig)) &&
                (await exists(currentTask)) &&
                (await hashFile(scheduledTaskConfig)) !== (await hashFile(currentTask)))
        );
    }
    async isInstalled() {
        const { exists, installedScript, installedManifest, installedLauncher, winswBinary, legacyExists } =
            this.context();
        return (
            (await legacyExists()) ||
            (await exists(winswBinary)) ||
            ((await exists(installedScript)) && (await exists(installedManifest)) && (await exists(installedLauncher)))
        );
    }
    /** @param {number} [method] @param {{replace?:boolean}} [options] */
    async install(method = 0, { replace = false } = {}) {
        const {
            path,
            prepareCredentials,
            io,
            sourceDirectory,
            installedDir,
            scheduledTaskConfig,
            runCommands,
            runScheduledTasks,
            waitForWindowsHelper
        } = this.context();
        const source = sourceDirectory();
        const { file: credentialFile } = await prepareCredentials();
        const manifest = JSON.parse(await io.readFile(path.join(source, "core-hashes.json"), "utf8"));
        const common = path.join(source, "../../common");
        const replaceScheduledTask = replace
            ? `schtasks /end /tn "Clash Core Service" >nul 2>&1 & ` +
              `schtasks /delete /tn "Clash Core Service" /F >nul 2>&1 & ` +
              "ping 127.0.0.1 -n 2 >nul & "
            : "";
        // sudo-prompt writes this value as one batch line. An inline `if`
        // would condition the entire command chain and make clean installs
        // silently do nothing when the destination does not exist.
        const coreDir = path.join(installedDir, "cores");
        const coreCopies = [...manifest.cores, ...(manifest.dependencies || [])]
            .map((/** @type {{name:string}} */ entry) => {
                if (!/^[\w.-]+$/.test(entry.name) || entry.name === "." || entry.name === "..")
                    throw new Error("Invalid service manifest");
                return `copy "${path.join(source, "..", entry.name)}" "${coreDir}" /Y >nul`;
            })
            .join(" && ");
        const copyHelper =
            `del /F /Q "${installedDir}" >nul 2>&1 & ` +
            `mkdir "${installedDir}" >nul 2>&1 & ` +
            `mkdir "${coreDir}" >nul 2>&1 & ` +
            `copy "${path.join(common, "clash-core-service.ps1")}" "${installedDir}" /Y >nul && ` +
            `copy "${path.join(common, "clash-core-service.cmd")}" "${installedDir}" /Y >nul && ` +
            `copy "${path.join(source, "core-hashes.json")}" "${installedDir}" /Y >nul && ` +
            `type nul > "${path.join(installedDir, "service-config.json")}" && ` +
            `icacls "${path.join(installedDir, "service-config.json")}" /inheritance:r /grant:r *S-1-5-18:F *S-1-5-32-544:F >nul && ` +
            `copy "${credentialFile}" "${path.join(installedDir, "service-config.json")}" /Y >nul && ${coreCopies} `;
        if (method === 0) {
            await runScheduledTasks(
                [{ cmd: "create", options: [`/xml "${scheduledTaskConfig}"`, "/F"] }, { cmd: "run" }],
                {
                    runBefore:
                        replaceScheduledTask +
                        copyHelper +
                        `&& copy "${path.join(common, "schtasks.xml")}" "${installedDir}" /Y >nul `
                }
            );
            await waitForWindowsHelper();
            return;
        }
        await runCommands(installedDir, [{ cmd: "install" }, { cmd: "start" }], {
            runBefore:
                copyHelper +
                `&& copy "${path.join(source, "service.exe")}" "${installedDir}" /Y ` +
                `&& copy "${path.join(common, "service.yml")}" "${installedDir}" /Y `
        });
        await waitForWindowsHelper();
    }
    async waitForWindowsHelper() {
        const { serviceApi, now, sleep } = this.context();
        const deadline = now() + 30000;
        while (now() < deadline) {
            try {
                if ((await serviceApi.ping(250)).status === 200) return;
            } catch (_error) {
                /* The helper may not listen yet; retry only until the bounded deadline. */
            }
            await sleep(100);
        }
        throw new Error("Windows Service Mode helper did not become reachable after installation");
    }
    /** @param {number} [method] */
    async installService(method = 0) {
        const { serviceApi, needUpdate, isInstalled, installService } = this.context();
        // Reinstall from an inactive old protocol must retire the old
        // task/service before rotating credentials and starting v2.
        if (await isInstalled()) {
            try {
                if (!(await needUpdate()) && (await serviceApi.ping(500)).status === 200) return;
            } catch (_unavailable) {
                /* An unreachable matching installation needs a deliberate update, not removal. */
            }
            const error = Object.assign(new Error("Service Mode is installed; retry management or choose Update"), {
                code: "CFW_SERVICE_REPAIR_REQUIRED"
            });
            throw error;
        }
        await installService(method);
    }
    async updateService() {
        const {
            exists,
            scheduledTaskConfig,
            winswBinary,
            legacyExists,
            stopWindowsHelper,
            uninstallService,
            installService
        } = this.context();
        if (await legacyExists()) {
            await uninstallService();
            await installService(0);
            return;
        }
        const method = (await exists(scheduledTaskConfig)) || !(await exists(winswBinary)) ? 0 : 1;
        if (method === 0) {
            await stopWindowsHelper();
            await installService(0, { replace: true });
            return;
        }
        await uninstallService();
        await installService(method);
    }
}

module.exports = { WindowsServiceInstaller };
