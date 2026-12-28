// @ts-check
"use strict";
const { MacDnsSession } = require("./mac-dns-session");

/**
 * @typedef {{pid: number}} ManagedTap
 * @typedef {{cancelled: boolean}} TapStart
 * @typedef {{killSpawned(process: ManagedTap): Promise<unknown>, setupTapDevice(install: boolean): Promise<unknown>,
 * spawnTun2socks(options: {currentProcess: null, mixedPort: number, allowMulticast: boolean, isCurrent: () => boolean,
 * onSpawn: (process: ManagedTap) => void}): Promise<ManagedTap | null>}} TapRuntime
 * @typedef {{sender: object, senderFrame: object}} NativeRequestEvent
 * @typedef {{getPath(name: string): string, isPackaged: boolean, quit(): void}} NativeApplication
 * @typedef {(command: string, options: {name: string}, callback: (error: Error | null, stdout?: string | Buffer, stderr?: string | Buffer) => void) => void} SudoExec
 * @typedef {object} NativeAdminDependencies
 * @property {NativeApplication} app
 * @property {() => {webContents: {mainFrame: object}} | null | undefined} getMainWindow
 * @property {() => {binaryPath: string, serviceMode: boolean} | null} getActiveCore
 * @property {typeof import("node:fs")} fs
 * @property {typeof import("node:path")} path
 * @property {typeof import("node:crypto")} crypto
 * @property {typeof import("node:child_process")} childProcess
 * @property {{exec: SudoExec}} sudoPrompt
 * @property {import("axios").AxiosStatic} axios
 * @property {(options?: {port?: number, host?: string}) => Promise<number>} getPort
 * @property {{openPath(path: string): Promise<string>}} shell
 * @property {NodeJS.Platform} platform
 * @property {NodeJS.Architecture} arch
 * @property {string | undefined} resourcesPath
 * @property {(options: {childProcess: typeof import("node:child_process"), sudoExec: SudoExec, path: typeof import("node:path"), platform: NodeJS.Platform, arch: NodeJS.Architecture, filesPath: string, tapInfo: object}) => TapRuntime} createTapRuntime
 * @property {typeof import("../../core/network/clash-service-api").createClashServiceApi} createClashServiceApi
 * @property {typeof import("../network/firewall-runtime").createFirewallRuntime} createFirewallRuntime
 * @property {typeof import("../service-mode/service-mode-manager").createServiceModeManager} createServiceModeManager
 * @property {Record<string, symbol>} SERVICE_STATUS
 * @property {(options: {platform: NodeJS.Platform, arch: NodeJS.Architecture, childProcess: typeof import("node:child_process"),
 * path: typeof import("node:path"), filesPath: string, clashPath: string,
 * runMacCommand: (args: string[]) => Promise<false | {success: boolean, output: unknown}>, parseBypass: (source: string) => unknown,
 * defaultBypass: string[]}) => {getStatus(): Promise<unknown>, stopIfOwned(): Promise<boolean>, set(request: {enabled: boolean, settings: Record<string, unknown>, mixedPort: number | null, innerServerPort: number | null}): Promise<boolean>}} createSystemProxyRuntime
 * @property {typeof import("../network/mac-system-proxy-command").createMacSystemProxyCommand} createMacSystemProxyCommand
 * @property {typeof import("../../../shared/features/network/proxy-defaults").getDefaultBypass} getDefaultBypass
 * @property {typeof import("../../../shared/features/settings/settings-repository").createSettingsRepository} createSettingsRepository
 * @property {typeof import("../../core/network/service-credentials").readServiceCredentialsAsync} readServiceCredentials
 * @property {typeof import("../../core/network/service-credentials").createServiceCredentialsAsync} createServiceCredentials
 * @property {typeof import("../../../shared/core/network/tcp-port").parsePort} parsePort
 * @property {typeof import("../../../shared/features/network/profile-network-effects").createProfileNetworkEffects} createProfileNetworkEffects
 * @property {typeof import("../../core/native/windows-service-paths").windowsServiceDirectory} windowsServiceDirectory
 */

class NativeAdminService {
    #dependencies;
    /** @type {ManagedTap | null} */
    #tunProcess = null;
    /** @type {TapRuntime | undefined} */
    #tunRuntime;
    /** @type {Promise<unknown>} */
    #tunQueue = Promise.resolve();
    /** @type {Promise<unknown>} */
    #tunStop = Promise.resolve();
    #tunStopPending = 0;
    /** @type {Map<string | TapStart, TapStart>} */
    #tunStarts = new Map();
    /** @type {string | undefined} */
    #tunProcessRequestId;
    /** @type {(() => void) | undefined} */
    #cancelDhcp;
    #serviceMutation = false;
    #tapSetupPending = 0;
    #proxyChanges = 0;
    /** @type {(()=>void)|undefined} */
    #proxyDrained;
    // Undefined means no outstanding change. A failed write or an unsupported
    // readback can require a warning, but cannot authorize another write.
    /** @type {{stopIfOwned():Promise<boolean>}|null|undefined} */
    #proxyOwner;
    #pacActive = false;
    #dns = new MacDnsSession();
    #profileNetworkEffects;
    #expectedFilesPath;
    #allowedClashPaths;
    /** @param {NativeAdminDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
        this.stopManagedTap = this.stopManagedTap.bind(this);
        this.isWindows = this.isWindows.bind(this);
        this.normalizePath = this.normalizePath.bind(this);
        this.requireExactPath = this.requireExactPath.bind(this);
        this.requireAllowedClashPath = this.requireAllowedClashPath.bind(this);
        this.requirePackagedCore = this.requirePackagedCore.bind(this);
        this.hashFile = this.hashFile.bind(this);
        const packagedResourcesPath =
            this.#dependencies.resourcesPath || this.#dependencies.path.dirname(this.#dependencies.app.getPath("exe"));
        this.#expectedFilesPath = this.#dependencies.app.isPackaged
            ? this.#dependencies.path.join(packagedResourcesPath, "static", "files")
            : this.#dependencies.path.resolve("static", "files");
        this.#allowedClashPaths = new Set(
            [
                this.#dependencies.path.resolve(this.#dependencies.app.getPath("home"), ".config", "clash"),
                this.#dependencies.path.resolve(this.#dependencies.app.getPath("exe"), "..", "data")
            ].map(this.normalizePath)
        );
        this.#profileNetworkEffects = this.#dependencies.createProfileNetworkEffects({
            childProcess: this.#dependencies.childProcess,
            getPort: this.#dependencies.getPort
        });
    }
    // Service mode keeps Core alive, but the local PAC endpoint and TAP
    // helper are owned by this app. A failed transition keeps the old owner.
    requiresDesktop() {
        return !!(
            this.#proxyChanges ||
            this.#pacActive ||
            this.#dns.hasChange() ||
            this.#tunProcess ||
            this.#tunStarts.size ||
            this.#tunStopPending ||
            this.#tapSetupPending
        );
    }
    // The dashboard has been retired. Only this failure exit lacks Home.quit.
    /** @param {(home:string)=>string[]|null|undefined} [getDnsReset] */
    async cleanupBlockedExit(getDnsReset) {
        if (this.#proxyChanges)
            await new Promise((resolve) => {
                this.#proxyDrained = () => resolve(undefined);
            });
        const owner = this.#proxyOwner;
        this.#proxyOwner = undefined;
        const proxy = owner === undefined || (!!owner && (await owner.stopIfOwned()));
        if (proxy) this.#pacActive = false;
        const dns = await this.#dns.restoreOnBlockedExit(getDnsReset).catch(() => false);
        return { proxy, dns };
    }
    /** @param {{preventDefault(): void}} event */
    onWillQuit(event) {
        this.#cancelDhcp?.();
        for (const startup of this.#tunStarts.values()) startup.cancelled = true;
        if (!this.#tunProcess && this.#tunStarts.size === 0 && !this.#tunStopPending) return;
        // Async process cleanup must finish before Electron stops its event loop.
        event.preventDefault();
        this.#tunQueue
            .then(this.stopManagedTap)
            .catch(() => {
                /* Shutdown also performs explicit TAP cleanup after draining this queue. */
            })
            .finally(() => {
                this.#dependencies.app.quit();
            });
    }
    /** @param {NativeRequestEvent} event @param {string} scope @param {string} action @param {Record<string, unknown>} payload */
    async execute(event, scope, action, payload = {}) {
        const mainWindow = this.#dependencies.getMainWindow();
        if (
            !mainWindow ||
            event.sender !== mainWindow.webContents ||
            event.senderFrame !== mainWindow.webContents.mainFrame
        ) {
            throw new Error("Native administrator request did not originate from the main window");
        }
        const filesPath = this.requireExactPath(payload.filesPath, this.#expectedFilesPath, "packaged files");
        const clashPath = this.requireAllowedClashPath(payload.clashPath);
        if (scope === "terminal") {
            if (this.#dependencies.platform !== "win32") return false;
            if (action === "loopback")
                return this.#dependencies.shell.openPath(
                    this.#dependencies.path.join(filesPath, "win", "common", "EnableLoopback.exe")
                );
            const port = this.#dependencies.parsePort(payload.port);
            if (
                action !== "open" ||
                typeof payload.selection !== "number" ||
                !Number.isInteger(payload.selection) ||
                ![0, 1, 2].includes(Number(payload.selection)) ||
                typeof payload.elevated !== "boolean" ||
                port === null
            )
                throw new Error("Invalid terminal request");
            const selection = /** @type {number} */ (payload.selection);
            const terminals = ["cmd", "powershell", "wt"];
            const proxy = `http://127.0.0.1:${port}`;
            if (payload.elevated) {
                return new Promise((resolve, reject) => {
                    // Every command fragment is fixed except an already validated integer port.
                    this.#dependencies.sudoPrompt.exec(
                        `set "http_proxy=${proxy}" && set "https_proxy=${proxy}" && start "" ${terminals[selection]}`,
                        { name: "Clash for Windows" },
                        (error) => (error ? reject(new Error("Terminal elevation failed")) : resolve(true))
                    );
                });
            }
            const child = this.#dependencies.childProcess.spawn(terminals[selection], [], {
                cwd: this.#dependencies.app.getPath("home"),
                windowsHide: false,
                detached: true,
                stdio: "ignore",
                env: { ...process.env, http_proxy: proxy, https_proxy: proxy }
            });
            child.on("error", () => {
                /* Detached terminal failures cannot be delivered after this request has returned. */
            });
            child.unref();
            return true;
        }
        if (scope === "profile-network") {
            if (!["has-tap", "renew-dhcp"].includes(action)) throw new Error("Unsupported profile network operation");
            if (this.#dependencies.platform !== "win32") return false;
            if (action === "has-tap") return this.#tapSetupPending ? null : this.#profileNetworkEffects.hasTap();
            this.#cancelDhcp?.();
            this.#cancelDhcp = this.#profileNetworkEffects.renewDhcp();
            return true;
        }
        const runMacCommand = this.#dependencies.createMacSystemProxyCommand({
            platform: this.#dependencies.platform,
            arch: this.#dependencies.arch,
            path: this.#dependencies.path,
            serviceApi: this.#dependencies.createClashServiceApi({
                client: this.#dependencies.axios,
                getCredentials: () =>
                    this.#dependencies.readServiceCredentials({
                        fs: this.#dependencies.fs,
                        path: this.#dependencies.path,
                        home: clashPath
                    })
            }),
            isDevelopmentMode: () => !this.#dependencies.app.isPackaged,
            getFilesPath: () => filesPath
        });
        if (scope === "tun") {
            if (this.#dependencies.platform !== "win32") return null;
            if (!["setup", "start", "stop", "cancel"].includes(action)) throw new Error("Unsupported TAP operation");
            if (
                action === "start" &&
                payload.allowMulticast !== undefined &&
                typeof payload.allowMulticast !== "boolean"
            )
                throw new Error("Invalid TAP multicast preference");
            const requestId = payload.requestId;
            if (requestId !== undefined && (typeof requestId !== "string" || !/^\d{1,16}-\d{1,16}$/.test(requestId)))
                throw new Error("Invalid TAP request identity");
            if (action === "cancel") {
                if (requestId === undefined) throw new Error("Missing TAP request identity");
                const startup = this.#tunStarts.get(requestId);
                if (startup) startup.cancelled = true;
                else if (this.#tunProcessRequestId === requestId) {
                    await this.stopManagedTap();
                }
                return null;
            }
            // Cancellation bypasses the native queue so an in-flight route poll can stop.
            if (action === "setup" && typeof payload.install !== "boolean")
                throw new Error("Invalid TAP setup request");
            if (action === "stop" || action === "setup")
                for (const startup of this.#tunStarts.values()) startup.cancelled = true;
            if (action === "start" && this.#tapSetupPending) return null;
            if (action === "setup") {
                this.#tapSetupPending++;
                this.#profileNetworkEffects.invalidateTap();
            }
            const startup = action === "start" ? { cancelled: false } : null;
            if (startup) {
                if (requestId !== undefined && this.#tunStarts.has(requestId))
                    throw new Error("Duplicate TAP request identity");
                this.#tunStarts.set(requestId ?? startup, startup);
            }
            const task = this.#tunQueue
                .then(async () => {
                    if (startup?.cancelled) return null;
                    if (action === "stop") {
                        await this.stopManagedTap();
                        return null;
                    }
                    // Uninstall does not use any saved address preferences.
                    const tapInfo = action === "setup" && !payload.install ? {} : payload.tapInfo || {};
                    if (typeof tapInfo !== "object" || Array.isArray(tapInfo)) throw new Error("Invalid TAP settings");
                    // Driver removal uses only the fixed packaged driver identity;
                    // invalid legacy address preferences must not prevent uninstall.
                    const runtime = this.#dependencies.createTapRuntime({
                        childProcess: this.#dependencies.childProcess,
                        sudoExec: this.#dependencies.sudoPrompt.exec,
                        path: this.#dependencies.path,
                        platform: this.#dependencies.platform,
                        arch: this.#dependencies.arch,
                        filesPath,
                        tapInfo
                    });
                    if (action === "setup") {
                        // Release the adapter handle before PnP installs or removes it.
                        await this.stopManagedTap();
                        try {
                            return await runtime.setupTapDevice(payload.install === true);
                        } catch (error) {
                            // A setup failure after STOP is different from STOP itself failing.
                            // Do not send command output or paths back to the page.
                            const code = error && typeof error === "object" && "code" in error ? error.code : "";
                            const known = [
                                "CFW_TAP_TIMEOUT",
                                "CFW_TAP_ARCH",
                                "CFW_TAP_RESTART",
                                "CFW_TAP_INCOMPLETE",
                                "CFW_TAP_MISSING"
                            ];
                            return {
                                tapStopped: true,
                                setupFailed: typeof code === "string" && known.includes(code) ? code : "CFW_TAP_SETUP"
                            };
                        }
                    }
                    const mixedPort = payload.mixedPort === 0 ? 0 : this.#dependencies.parsePort(payload.mixedPort);
                    if (mixedPort === null) throw new Error("Invalid TAP proxy port");
                    await this.stopManagedTap();
                    this.#tunRuntime = runtime;
                    this.#tunProcess = await runtime.spawnTun2socks({
                        currentProcess: null,
                        mixedPort,
                        allowMulticast: payload.allowMulticast === true,
                        isCurrent: () => !startup?.cancelled,
                        // Keep ownership even if readiness and subsequent cleanup fail.
                        onSpawn: (processHandle) => {
                            this.#tunProcess = processHandle;
                            this.#tunProcessRequestId = requestId;
                        }
                    });
                    if (this.#tunProcess) this.#tunProcessRequestId = requestId;
                    return this.#tunProcess ? { pid: this.#tunProcess.pid } : null;
                })
                .finally(() => {
                    if (startup) this.#tunStarts.delete(requestId ?? startup);
                    if (action === "setup") {
                        this.#tapSetupPending--;
                        this.#profileNetworkEffects.invalidateTap();
                    }
                });
            this.#tunQueue = task.catch(() => {
                /* Return the original task to its caller while keeping the TAP queue usable. */
            });
            return task;
        }

        if (scope === "system-proxy") {
            const runtime = this.#dependencies.createSystemProxyRuntime({
                platform: this.#dependencies.platform,
                arch: this.#dependencies.arch,
                childProcess: this.#dependencies.childProcess,
                path: this.#dependencies.path,
                filesPath,
                clashPath,
                runMacCommand,
                parseBypass: require("yaml").parse,
                defaultBypass: this.#dependencies.getDefaultBypass(this.#dependencies.platform)
            });
            if (action === "status") return runtime.getStatus();
            if (
                action !== "set" ||
                typeof payload.enabled !== "boolean" ||
                this.#dependencies.parsePort(payload.mixedPort) === null
            )
                throw new Error("Invalid system proxy request");
            this.#proxyChanges++;
            try {
                const settingsFile = this.#dependencies.path.join(clashPath, "cfw-settings.yaml");
                try {
                    const resolved = await this.#dependencies.fs.promises.realpath(settingsFile);
                    if (this.normalizePath(this.#dependencies.path.dirname(resolved)) !== this.normalizePath(clashPath))
                        throw Error("System proxy settings escape their home");
                } catch (error) {
                    if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
                }
                /** @type {Record<string, unknown>} */
                const settings = await this.#dependencies
                    .createSettingsRepository({
                        fs: this.#dependencies.fs,
                        path: this.#dependencies.path,
                        yaml: require("yaml")
                    })
                    .loadAsync(clashPath);
                if (
                    payload.enabled &&
                    settings.systemProxyTypeIndex === 1 &&
                    this.#dependencies.parsePort(payload.innerServerPort) === null
                )
                    throw new Error("Invalid PAC port");
                const applied = await runtime.set({
                    enabled: payload.enabled,
                    settings,
                    mixedPort: this.#dependencies.parsePort(payload.mixedPort),
                    innerServerPort: this.#dependencies.parsePort(payload.innerServerPort)
                });
                if (applied) this.#proxyOwner = payload.enabled ? (this.isWindows() ? runtime : null) : undefined;
                else if (payload.enabled && this.#proxyOwner === undefined) this.#proxyOwner = null;
                if (applied && this.isWindows())
                    this.#pacActive = payload.enabled && settings.systemProxyTypeIndex === 1;
                return applied;
            } finally {
                this.#proxyChanges--;
                if (!this.#proxyChanges) {
                    this.#proxyDrained?.();
                    this.#proxyDrained = undefined;
                }
            }
        }
        if (scope === "dns") {
            if (this.#dependencies.platform !== "darwin") return { success: false, output: "" };
            if (
                !["query", "reset"].includes(action) &&
                !(
                    action === "set" &&
                    Array.isArray(payload.addresses) &&
                    payload.addresses.length > 0 &&
                    payload.addresses.length <= 16 &&
                    payload.addresses.every((address) => typeof address === "string" && require("net").isIP(address))
                )
            )
                throw new Error("Invalid DNS operation");
            const { sender: owner, senderFrame: frame } = event;
            return this.#dns.execute(
                {
                    owner,
                    frame,
                    home: clashPath,
                    run: runMacCommand,
                    current: () =>
                        this.#dependencies.getMainWindow()?.webContents === owner &&
                        mainWindow.webContents.mainFrame === frame
                },
                action,
                payload
            );
        }

        if (scope === "firewall") {
            if (!this.isWindows()) return false;
            const packagedCore = await this.requirePackagedCore(payload.binaryPath, filesPath);
            let active = this.#dependencies.getActiveCore();
            if (!active) {
                try {
                    // A lightweight reopen has no local launch history. Only the
                    // authenticated helper can establish the running core identity.
                    const serviceApi = this.#dependencies.createClashServiceApi({
                        client: this.#dependencies.axios,
                        getCredentials: () =>
                            this.#dependencies.readServiceCredentials({
                                fs: this.#dependencies.fs,
                                path: this.#dependencies.path,
                                home: clashPath
                            })
                    });
                    const identity = await serviceApi.getCoreStatus();
                    if (identity?.running === true && identity.core === this.#dependencies.path.basename(packagedCore))
                        active = { binaryPath: packagedCore, serviceMode: true };
                } catch (_unavailable) {
                    /* An unavailable helper provides no trusted identity; retain the packaged-core fallback. */
                }
            }
            let binaryPath = packagedCore;
            if (
                active?.serviceMode &&
                this.normalizePath(await this.#dependencies.fs.promises.realpath(active.binaryPath)) ===
                    this.normalizePath(packagedCore)
            ) {
                const directory = this.#dependencies.path.join(
                    this.#dependencies.windowsServiceDirectory(this.#dependencies.path),
                    "cores"
                );
                const installed = this.#dependencies.path.join(
                    directory,
                    this.#dependencies.path.basename(packagedCore)
                );
                binaryPath = await this.#dependencies.fs.promises.realpath(installed);
                // The renderer still names only packaged identities. Service paths
                // come from the protected installation, never from IPC payloads.
                if (
                    this.normalizePath(binaryPath) !== this.normalizePath(installed) ||
                    this.normalizePath(await this.#dependencies.fs.promises.realpath(directory)) !==
                        this.normalizePath(directory)
                )
                    throw new Error("Service core is redirected");
            }
            const firewall = this.#dependencies.createFirewallRuntime({
                isWindows: this.isWindows,
                exec: this.#dependencies.childProcess.exec,
                sudoExec: this.#dependencies.sudoPrompt.exec,
                getBinaryPath: () => binaryPath,
                realpath: this.#dependencies.fs.promises.realpath
            });
            if (action !== "status" && action !== "add" && action !== "remove") {
                throw new Error("Unsupported firewall administrator action");
            }
            return firewall[action]();
        }

        if (scope === "service") {
            const serviceApi = this.#dependencies.createClashServiceApi({
                client: this.#dependencies.axios,
                getCredentials: () =>
                    this.#dependencies.readServiceCredentials({
                        fs: this.#dependencies.fs,
                        path: this.#dependencies.path,
                        home: clashPath
                    })
            });
            const manager = this.#dependencies.createServiceModeManager({
                platform: this.#dependencies.platform,
                arch: this.#dependencies.arch,
                fs: this.#dependencies.fs,
                path: this.#dependencies.path,
                sudoExec: this.#dependencies.sudoPrompt.exec,
                serviceApi,
                getFilesPath: () => filesPath,
                getClashPath: () => clashPath,
                hashFile: this.hashFile,
                prepareCredentials: () =>
                    this.#dependencies.createServiceCredentials({
                        fs: this.#dependencies.fs,
                        path: this.#dependencies.path,
                        crypto: this.#dependencies.crypto,
                        home: clashPath,
                        protectFile:
                            this.#dependencies.platform === "win32"
                                ? async (file) => {
                                      const identity = await this.#credentialCommand("whoami", [
                                          "/user",
                                          "/fo",
                                          "csv",
                                          "/nh"
                                      ]);
                                      const sid = identity.match(/S-1-5-[\d-]+/)?.[0];
                                      if (!sid) throw new Error("Cannot secure Service Mode credentials");
                                      await this.#credentialCommand("icacls", [
                                          file,
                                          "/inheritance:r",
                                          "/grant:r",
                                          `*${sid}:(F)`,
                                          "*S-1-5-18:(F)",
                                          "*S-1-5-32-544:(F)"
                                      ]);
                                  }
                                : undefined
                    })
            });
            if (action === "inspect") return manager.inspect();
            if (action === "status") {
                const status = await manager.statusService();
                return (
                    Object.keys(this.#dependencies.SERVICE_STATUS).find(
                        (name) => this.#dependencies.SERVICE_STATUS[name] === status
                    ) || "Unknown"
                );
            }
            if (action === "need-update") {
                if (await manager.needUpdate()) return true;
                try {
                    await serviceApi.ping(400);
                } catch (error) {
                    if (typeof error !== "object" || error === null) return false;
                    return (
                        ("code" in error && error.code === "CFW_SERVICE_UPDATE_REQUIRED") ||
                        ("response" in error &&
                            typeof error.response === "object" &&
                            error.response !== null &&
                            "status" in error.response &&
                            error.response.status === 403)
                    );
                }
                return false;
            }
            if (["install", "uninstall", "update"].includes(action)) {
                if (this.#serviceMutation) throw new Error("A Service Mode operation is already in progress");
                this.#serviceMutation = true;
                try {
                    if (action === "install") {
                        const method = payload.method === undefined ? 0 : Number(payload.method);
                        if (this.#dependencies.platform === "win32" && ![0, 1].includes(method)) {
                            throw new Error("Unsupported Windows Service Mode install method");
                        }
                        await manager.installService(this.#dependencies.platform === "win32" ? method : undefined);
                    } else if (action === "uninstall") {
                        await manager.uninstallService();
                    } else {
                        await manager.updateService();
                    }
                    return true;
                } finally {
                    this.#serviceMutation = false;
                }
            }
            throw new Error("Unsupported Service Mode administrator action");
        }

        throw new Error("Unsupported native administrator scope");
    }
    stopManagedTap() {
        if (!this.#tunProcess) return this.#tunStop;
        const processHandle = this.#tunProcess,
            runtime = this.#tunRuntime,
            requestId = this.#tunProcessRequestId;
        if (!runtime) throw Error("TAP process has no owning runtime");
        this.#tunProcess = null;
        this.#tunProcessRequestId = undefined;
        this.#tunStopPending++;
        const stopped = this.#tunStop
            .then(() => runtime.killSpawned(processHandle))
            .catch((error) => {
                // Retain ownership on failure so the next stop/setup can retry.
                if (!this.#tunProcess) {
                    this.#tunProcess = processHandle;
                    this.#tunRuntime = runtime;
                    this.#tunProcessRequestId = requestId;
                }
                throw error;
            })
            .finally(() => {
                this.#tunStopPending--;
            });
        this.#tunStop = stopped.catch(() => {
            /* The next operation must run even if the previous TAP stop failed. */
        });
        return stopped;
    }
    isWindows() {
        return this.#dependencies.platform === "win32";
    }
    /** @param {string} value */
    normalizePath(value) {
        return this.#dependencies.platform === "win32" ? value.toLowerCase() : value;
    }
    /** @param {unknown} candidate @param {string} expected @param {string} label */
    requireExactPath(candidate, expected, label) {
        if (
            typeof candidate !== "string" ||
            this.normalizePath(this.#dependencies.path.resolve(candidate)) !==
                this.normalizePath(this.#dependencies.path.resolve(expected))
        ) {
            throw new Error(`Invalid ${label} path`);
        }
        return this.#dependencies.path.resolve(expected);
    }
    /** @param {unknown} candidate */
    requireAllowedClashPath(candidate) {
        if (typeof candidate !== "string") throw new Error("Invalid CFW data directory");
        const resolved = this.#dependencies.path.resolve(candidate);
        if (!this.#allowedClashPaths.has(this.normalizePath(resolved))) {
            throw new Error("CFW data directory is outside the allowed locations");
        }
        return resolved;
    }
    /** @param {unknown} candidate @param {string} filesPath */
    async requirePackagedCore(candidate, filesPath) {
        if (typeof candidate !== "string") throw new Error("Invalid packaged core path");
        const resolved = await this.#dependencies.fs.promises.realpath(candidate);
        const relative = this.#dependencies.path.relative(
            await this.#dependencies.fs.promises.realpath(filesPath),
            resolved
        );
        if (relative.startsWith("..") || this.#dependencies.path.isAbsolute(relative)) {
            throw new Error("Core binary is outside the packaged files directory");
        }
        const names = new Set([
            "clash-win64.exe",
            "clash-win-arm64.exe",
            "mihomo-windows-amd64.exe",
            "mihomo-windows-arm64.exe"
        ]);
        if (!names.has(this.#dependencies.path.basename(resolved).toLowerCase())) {
            throw new Error("Core binary is not an allowed packaged executable");
        }
        return resolved;
    }
    /** @param {string} executable @param {string[]} args @returns {Promise<string>} */
    #credentialCommand(executable, args) {
        return new Promise((resolve, reject) => {
            this.#dependencies.childProcess.execFile(
                executable,
                args,
                { windowsHide: true, encoding: "utf8" },
                (error, stdout) => {
                    if (error) reject(new Error("Cannot secure Service Mode credentials"));
                    else resolve(stdout);
                }
            );
        });
    }

    /** @param {string} file */
    async hashFile(file) {
        return this.#dependencies.crypto
            .createHash("sha256")
            .update(await this.#dependencies.fs.promises.readFile(file))
            .digest("hex");
    }
}

module.exports = { NativeAdminService };
