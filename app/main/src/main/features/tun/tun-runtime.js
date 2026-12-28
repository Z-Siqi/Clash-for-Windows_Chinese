// @ts-check
"use strict";

const { sleep: delay } = require("../../../shared/core/time/delay");
const { applicationConsole } = require("../../core/native/application-console");

const { execFileAsync } = require("../../../shared/core/process/commands");
const { tapRouteState, TapAddressPolicy } = require("./tap-route-state");
const { createMulticastRoutes } = require("./multicast-routes");
/** @typedef {import('./multicast-routes').MulticastLease} MulticastLease */
/**
 * @typedef {{pid?:number,exitCode?:number|null,signalCode?:string|null,kill?:(signal?:NodeJS.Signals)=>boolean,
 * once?:{(name:'error',listener:(error:Error)=>void):unknown,(name:'exit',listener:(code:number|null,
 * signal:string|null)=>void):unknown,(name:'spawn',listener:()=>void):unknown},
 * removeListener?:{(name:'exit'|'spawn',listener:()=>void):unknown,(name:'error',
 * listener:(error:Error)=>void):unknown}}} TapProcess
 */
/** @typedef {{exists:boolean,configured:boolean,interfaceIndex?:number,needsUpgrade?:boolean}} TapState */
/** @typedef {{currentProcess?:(TapProcess & {pid:number})|null,mixedPort:number,allowMulticast?:boolean,isCurrent?:()=>boolean,onSpawn?:(process:TapProcess & {pid:number})=>void}} TapSpawnRequest */
/** @typedef {{acquire:(timeout?:number)=>Promise<MulticastLease|null>,release:(lease:MulticastLease|null|undefined)=>Promise<unknown>}} MulticastController */
/** @typedef {(command:string,options:{name:string},callback:(error:Error|null,stdout?:string|Buffer,stderr?:string|Buffer)=>void)=>void} TapElevation */
/**
 * @typedef {{childProcess:typeof import('node:child_process'),sudoExec:TapElevation,
 * path:typeof import('node:path'),platform:NodeJS.Platform,arch:NodeJS.Architecture,filesPath:string,
 * tapInfo?:Partial<import('./tap-route-state').TapAddresses>|null,logger?:{info:(message:string)=>unknown,
 * warn?:(message:string)=>unknown},sleep?:(milliseconds:number)=>Promise<unknown>,now?:()=>number,
 * readTapState?:(timeout?:number)=>Promise<TapState>,multicastRoutes?:MulticastController}} TunDependencies
 */

/** Owns TAP setup, bounded native process readiness and retryable route leases. */
class TunRuntime {
    #dependencies;
    #addresses;
    /** @type {MulticastController|undefined} */
    #multicast;
    /** @type {WeakMap<TapProcess,{value:MulticastLease,releasing?:Promise<void>|null}>} */
    #routeLeases = new WeakMap();
    /** @param {TunDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = {
            ...dependencies,
            logger: dependencies.logger || applicationConsole,
            sleep: dependencies.sleep || delay,
            now: dependencies.now || (() => performance.now())
        };
        this.#addresses = new TapAddressPolicy(dependencies.tapInfo);
        this.#multicast = dependencies.multicastRoutes;
    }
    #getMulticast() {
        return (this.#multicast ||= createMulticastRoutes(this.#dependencies));
    }
    /** @param {TapProcess} processHandle */
    #releaseMulticast(processHandle) {
        const lease = this.#routeLeases.get(processHandle);
        if (!lease) return Promise.resolve();
        if (!lease.releasing)
            lease.releasing = Promise.resolve()
                .then(() => this.#getMulticast().release(lease.value))
                .then(
                    () => {
                        this.#routeLeases.delete(processHandle);
                    },
                    (error) => {
                        lease.releasing = null;
                        throw error;
                    }
                );
        return lease.releasing;
    }
    /** @param {number} [timeout] @returns {Promise<TapState>} */
    async #queryTapState(timeout = 5000) {
        const { childProcess, path, filesPath, readTapState } = this.#dependencies;
        if (readTapState) return readTapState(timeout);
        const { ip, subnet, gateway } = this.#addresses;
        const script = path.join(filesPath, "win", "common", "tun2socks", "get_tap_state.ps1");
        const output = await execFileAsync(
            childProcess,
            "powershell.exe",
            [
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
                script,
                "-IP",
                ip,
                "-Subnet",
                subnet,
                "-Gateway",
                gateway
            ],
            { timeout }
        );
        /** @type {unknown} */
        const state = JSON.parse(String(output).trim());
        if (
            !state ||
            typeof state !== "object" ||
            !("configured" in state) ||
            typeof state.configured !== "boolean" ||
            !("exists" in state) ||
            typeof state.exists !== "boolean"
        )
            throw Error("Invalid TAP adapter state");
        return {
            configured: state.configured,
            exists: state.exists,
            needsUpgrade: "needsUpgrade" in state && state.needsUpgrade === true,
            interfaceIndex:
                "interfaceIndex" in state && typeof state.interfaceIndex === "number" ? state.interfaceIndex : undefined
        };
    }
    /** @param {TapProcess} child @returns {Promise<void>} */
    #waitForSpawn(child) {
        return new Promise((resolve, reject) => {
            const finish = () => {
                cleanup();
                resolve();
            };
            /** @param {Error} error */
            const fail = (error) => {
                cleanup();
                reject(error);
            };
            const cleanup = () => {
                child.removeListener?.("spawn", finish);
                child.removeListener?.("error", fail);
            };
            // Node reports ENOENT asynchronously with no PID. Wait for that real
            // outcome before publishing ownership or touching native routes.
            child.once?.("spawn", finish);
            child.once?.("error", fail);
        });
    }
    /** @param {string} command @param {((success:boolean)=>void)|null} [callback] */
    async sudoRun(command, callback = null) {
        const { childProcess, sudoExec } = this.#dependencies;
        const administrator = await this.#isAdministrator();
        return new Promise((resolve, reject) => {
            /** @type {Parameters<TapElevation>[2]} */
            const complete = (error, stdout, stderr) => {
                if (/CFW_TAP_SETUP_TIMEOUT/.test(`${stdout || ""}\n${stderr || ""}`)) {
                    reject(
                        Object.assign(
                            new Error(
                                "TAP adapter configuration is not complete after the setup deadline. Retry once Windows has finished initializing the adapter."
                            ),
                            { code: "CFW_TAP_TIMEOUT" }
                        )
                    );
                    return;
                }
                if (callback) callback(error === undefined || error === null);
                resolve(error === undefined || error === null);
            };
            if (!administrator) {
                sudoExec(command, { name: "Clash for Windows" }, complete);
                return;
            }
            childProcess.exec(command, { windowsHide: true }, complete);
        });
    }

    async #isAdministrator() {
        const { childProcess } = this.#dependencies;
        try {
            await execFileAsync(childProcess, "net", ["session"]);
            return true;
        } catch (_error) {
            return false;
        }
    }

    /** @param {boolean} [install] */
    async setupTapDevice(install = true) {
        const { platform, arch, path, filesPath } = this.#dependencies;
        const { ip, subnet, gateway } = this.#addresses;
        if (platform !== "win32") return false;
        // This installer and its kernel driver target Windows x64 only.
        if (arch !== "x64")
            throw Object.assign(
                new Error("The packaged TAP driver is unavailable for this architecture; use native TUN Mode"),
                { code: "CFW_TAP_ARCH" }
            );
        const folder = path.join(filesPath, "win", "common", "tun2socks");
        const tapArch = "amd64";
        const script = path.join(folder, `${install ? "add" : "remove"}_tap_device.bat`);
        if (!install) return this.sudoRun(`"${script}" ${tapArch} ${ip} ${subnet} ${gateway}`);
        const before = await this.#queryTapState();
        if (before.configured && !before.needsUpgrade) return true;
        // Adapter queries inside a batch file have no Node timeout and can
        // stall after PnP removal. Select repair here using the bounded reader.
        const operation = before.needsUpgrade ? " update" : before.exists ? " configure" : "";
        let succeeded, commandError;
        try {
            succeeded = await this.sudoRun(`"${script}" ${tapArch} ${ip} ${subnet} ${gateway}${operation}`);
        } catch (error) {
            commandError = error;
        }
        const actual = await this.#queryTapState();
        if (actual.needsUpgrade)
            throw Object.assign(
                Error("TAP driver update could not be confirmed. Check Windows for a pending restart."),
                { code: "CFW_TAP_RESTART" }
            );
        if (actual.configured) return true;
        if (actual.exists)
            throw Object.assign(
                Error(
                    "TAP is installed, but its address, mask, gateway or DNS configuration is incomplete. Retry TAP setup; the driver does not need to be installed again."
                ),
                { code: "CFW_TAP_INCOMPLETE" }
            );
        if (commandError) throw commandError;
        if (succeeded)
            throw Object.assign(Error("The TAP installer exited, but the configured cfw-tap adapter was not found."), {
                code: "CFW_TAP_MISSING"
            });
        return false;
    }

    /** @param {TapSpawnRequest} request @returns {Promise<(TapProcess & {pid:number})|null>} */
    async spawnTun2socks({
        currentProcess = null,
        mixedPort,
        allowMulticast = false,
        isCurrent = () => true,
        onSpawn = () => {
            /* Callers may omit the spawn notification. */
        }
    }) {
        const { platform, arch, path, filesPath, logger, childProcess, now, sleep } = this.#dependencies;
        const { ip, subnet, gateway } = this.#addresses;
        if (platform === "darwin" || platform === "linux") return currentProcess;
        if (typeof allowMulticast !== "boolean") throw Error("Invalid TAP multicast preference");
        if (!isCurrent()) return currentProcess;
        logger.info("Spawn go-tun2socks");
        if (currentProcess) await this.killSpawned(currentProcess);
        if (!mixedPort) return null;

        const args = [
            "-tunName",
            "cfw-tap",
            "-tunDns",
            ip,
            "-tunAddr",
            ip,
            "-tunMask",
            subnet,
            "-tunGw",
            gateway,
            "-proxyServer",
            `127.0.0.1:${mixedPort}`,
            "-loglevel",
            "none",
            `-allowMulticast=${allowMulticast}`
        ];
        if (arch !== "x64" && arch !== "arm64") throw Error("Unsupported TAP process architecture");
        const binaryFolder = path.join(filesPath, "win", { x64: "x64", arm64: "arm64" }[arch]);
        const spawned = childProcess.spawn(path.join(binaryFolder, "go-tun2socks.exe"), args, {
            cwd: binaryFolder,
            windowsHide: true,
            shell: false
        });
        /** @type {Error|undefined} */
        let processError;
        spawned.on?.("error", (error) => {
            processError ||= error;
        });
        if (!Number.isSafeInteger(spawned.pid) || !spawned.pid || spawned.pid < 1) await this.#waitForSpawn(spawned);
        if (processError) throw processError;
        if (!Number.isSafeInteger(spawned.pid) || !spawned.pid || spawned.pid < 1)
            throw Error("TAP process could not be started");
        const processHandle = /** @type {TapProcess & {pid:number}} */ (spawned);
        processHandle.once?.("exit", (code, signal) => {
            processError ||= Error(
                `go-tun2socks exited before TAP was ready (code ${code}, signal ${signal || "none"}).`
            );
        });
        processHandle.once?.("exit", () => {
            this.#releaseMulticast(processHandle).catch(() => logger.warn?.("Could not restore TAP multicast route"));
        });
        try {
            onSpawn(processHandle);
        } catch (error) {
            await this.killSpawned(processHandle);
            throw error;
        }

        // PnP can take longer than two seconds. Observe active routes within
        // one bounded budget, without treating a duplicate ADD as failure.
        const deadline = now() + 10000;
        if (!allowMulticast && isCurrent()) {
            try {
                const lease = await this.#getMulticast().acquire(Math.min(3000, Math.max(1, deadline - now())));
                if (lease) this.#routeLeases.set(processHandle, { value: lease });
            } catch (error) {
                await this.killSpawned(processHandle);
                throw error;
            }
        }
        let ready = false;
        /** @type {unknown} */
        let lastError;
        for (; now() < deadline;) {
            // A profile switch may supersede startup while the adapter route is pending.
            if (!isCurrent()) {
                await this.killSpawned(processHandle);
                return null;
            }
            if (processError) break;
            try {
                const routes = (
                    await execFileAsync(childProcess, "route", ["print", "-4"], {
                        timeout: Math.max(1, Math.min(1000, deadline - now()))
                    })
                ).toString();
                if (processError) break;
                if (!isCurrent()) {
                    await this.killSpawned(processHandle);
                    return null;
                }
                const state = tapRouteState(routes, { ip, subnet, gateway });
                if (state.defaultRoute) {
                    ready = true;
                    break;
                }
                if (state.connected) {
                    const adapter = await this.#queryTapState(Math.max(1, deadline - now()));
                    if (!isCurrent()) {
                        await this.killSpawned(processHandle);
                        return null;
                    }
                    if (processError) break;
                    if (
                        typeof adapter.interfaceIndex !== "number" ||
                        !Number.isInteger(adapter.interfaceIndex) ||
                        adapter.interfaceIndex < 1
                    )
                        throw Error("TAP interface index is unavailable");
                    if (now() >= deadline) break;
                    await execFileAsync(
                        childProcess,
                        "route",
                        [
                            "add",
                            "0.0.0.0",
                            "mask",
                            "0.0.0.0",
                            gateway,
                            "metric",
                            "1",
                            "if",
                            String(adapter.interfaceIndex)
                        ],
                        { timeout: Math.max(1, Math.min(1000, deadline - now())) }
                    );
                    // Re-read after ADD, including when another owner/PnP has
                    // installed the same route and ADD reports "already exists".
                }
            } catch (error) {
                lastError = error;
            }
            if (now() < deadline) await sleep(Math.min(250, deadline - now()));
        }
        if (!isCurrent()) {
            await this.killSpawned(processHandle);
            return null;
        }
        if (!ready || processError) {
            const failure =
                processError ||
                new Error(
                    `TAP active route did not become ready within 10 seconds.${lastError instanceof Error ? ` ${lastError.message}` : ""}`
                );
            await this.killSpawned(processHandle);
            throw failure;
        }
        return processHandle;
    }

    /** @param {TapProcess|null|undefined} processHandle */
    async killSpawned(processHandle) {
        const { platform, childProcess } = this.#dependencies;
        const pid = processHandle && processHandle.pid;
        if (!processHandle || typeof pid !== "number" || !Number.isSafeInteger(pid) || pid <= 0) return;
        // Do not use a PID after its owned process exited and Windows may reuse it.
        if (processHandle.exitCode != null || processHandle.signalCode != null) {
            await this.#releaseMulticast(processHandle);
            return;
        }
        if (typeof processHandle.kill === "function" && typeof processHandle.once === "function") {
            // Use the owned OS handle rather than a PID that Windows could reuse.
            await new Promise((resolve, reject) => {
                const exited = () => {
                    clearTimeout(timer);
                    processHandle.removeListener?.("exit", exited);
                    resolve(undefined);
                };
                const timer = setTimeout(() => {
                    processHandle.removeListener?.("exit", exited);
                    reject(Error("The managed TAP process did not stop; retry before changing TAP settings."));
                }, 2000);
                processHandle.once?.("exit", exited);
                try {
                    if (
                        !processHandle.kill?.("SIGKILL") &&
                        processHandle.exitCode == null &&
                        processHandle.signalCode == null
                    ) {
                        clearTimeout(timer);
                        processHandle.removeListener?.("exit", exited);
                        reject(Error("Could not stop the managed TAP process."));
                    }
                } catch (error) {
                    clearTimeout(timer);
                    processHandle.removeListener?.("exit", exited);
                    reject(error);
                }
            });
        } else if (platform === "win32") {
            await execFileAsync(childProcess, "taskkill", ["/F", "/PID", String(pid)], { timeout: 1000 });
        }
        await this.#releaseMulticast(processHandle);
    }
}
/** @param {TunDependencies} dependencies */
function createTunRuntime(dependencies) {
    return new TunRuntime(dependencies);
}
module.exports = { createTunRuntime, TunRuntime };
