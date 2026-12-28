// @ts-check
"use strict";

const FIREWALL_DESCRIPTION = "Work with Clash for Windows.";
const { applicationConsole } = require("../../core/native/application-console");

/** @typedef {(error:Error|null,stdout?:string|Buffer,stderr?:string|Buffer)=>void} CommandCallback */
/**
 * @typedef {{isWindows:()=>boolean,exec:(command:string,options:{windowsHide:boolean},
 * callback:CommandCallback)=>unknown,sudoExec:(command:string,options:{name:string},
 * callback:CommandCallback)=>unknown,getBinaryPath:()=>string,realpath:(file:string)=>Promise<string>,
 * elevationName?:string}} FirewallDependencies
 */
/** Owns the fixed firewall rule and encoded native commands for the active core. */
class FirewallRuntime {
    /** @param {FirewallDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
    }
    /** @param {boolean} elevated @param {string} script */
    #run(elevated, script) {
        const { exec, sudoExec, elevationName = "ClashforWindows" } = this.dependencies;
        return new Promise((resolve, reject) => {
            const encoded = Buffer.from(script, "utf16le").toString("base64");
            const command =
                "powershell.exe -NoLogo -NoProfile -NonInteractive " +
                `-ExecutionPolicy Bypass -EncodedCommand ${encoded}`;
            /** @type {CommandCallback} */
            const callback = (error, stdout = "", stderr = "") => {
                if (error) {
                    reject(Object.assign(error, { stdout: String(stdout), stderr: String(stderr) }));
                    return;
                }
                resolve({ stdout: String(stdout), stderr: String(stderr) });
            };
            if (elevated) sudoExec(command, { name: elevationName }, callback);
            else exec(command, { windowsHide: true }, callback);
        });
    }
    /** @param {string} value */
    #literal(value) {
        return `'${String(value).replace(/'/g, "''")}'`;
    }
    #binaryPath() {
        return this.dependencies.realpath(this.dependencies.getBinaryPath());
    }
    async status() {
        if (!this.dependencies.isWindows()) return false;
        try {
            const script = [
                "$ErrorActionPreference = 'Stop'",
                `$program = ${this.#literal(await this.#binaryPath())}`,
                `$description = ${this.#literal(FIREWALL_DESCRIPTION)}`,
                "$filters = Get-NetFirewallRule -Description $description -ErrorAction SilentlyContinue | Where-Object { $_.Enabled -eq 'True' } | Get-NetFirewallApplicationFilter",
                "[Console]::Out.Write((@($filters | Where-Object { $_.Program -ieq $program }).Count -gt 0))"
            ].join("\n");
            const result = await this.#run(false, script);
            return result.stdout.trim().toLowerCase() === "true";
        } catch (_error) {
            applicationConsole.error("CFW_FIREWALL_STATUS_FAILED");
            return false;
        }
    }

    async add() {
        if (!this.dependencies.isWindows()) return false;
        const script = [
            "$ErrorActionPreference = 'Stop'",
            `$program = ${this.#literal(await this.#binaryPath())}`,
            `$description = ${this.#literal(FIREWALL_DESCRIPTION)}`,
            "Remove-NetFirewallRule -Description $description -ErrorAction SilentlyContinue",
            "'TCP', 'UDP' | ForEach-Object {",
            "  New-NetFirewallRule -DisplayName 'Clash Core' -Profile Private,Public -Description $description -Direction Inbound -Protocol $_ -Action Allow -Program $program | Out-Null",
            "}"
        ].join("\n");
        await this.#run(true, script);
        return this.status();
    }

    async remove() {
        if (!this.dependencies.isWindows()) return false;
        const script =
            "$ErrorActionPreference = 'Stop'\n" +
            `$description = ${this.#literal(FIREWALL_DESCRIPTION)}\n` +
            "Remove-NetFirewallRule -Description $description -ErrorAction SilentlyContinue";
        await this.#run(true, script);
        return !(await this.status());
    }
}

/** @param {FirewallDependencies} dependencies */
function createFirewallRuntime(dependencies) {
    return new FirewallRuntime(dependencies);
}
module.exports = { FIREWALL_DESCRIPTION, createFirewallRuntime, FirewallRuntime };
