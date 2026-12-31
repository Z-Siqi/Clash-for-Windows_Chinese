// @ts-check
"use strict";
const { registerQuitCleanup } = require("../core/native/quit-cleanup");

const { IPC_CHANNELS } = require("../../shared/core/ipc/contracts");
const { sendToRenderer } = require("../core/native/ipc-sender");
const { DashboardDocumentLifetime } = require("../core/native/dashboard-document-lifetime");
const { nativeDialogs } = require("../core/native/electron-bindings");

const { ProfilesRepositoryService } = require("../features/profiles/profiles-repository-service");
const { RepositoryFailures } = require("../core/storage/repository-failures");
const { ProfileFilesService } = require("../features/profiles/profile-files-service");
const { RepositoryDirectories } = require("../core/storage/repository-directories");
const { SettingsRepositoryService } = require("../features/settings/settings-repository-service");
const { ProfileFileWatchers } = require("../features/profiles/profile-file-watchers");
const { createSettingsRepository } = require("../../shared/features/settings/settings-repository");
const { createProfilesRepository } = require("../../shared/features/profiles/profiles-repository");
const { createCoreConfigRepository } = require("../../shared/features/settings/core-config-repository");
const { createPacServerRuntime } = require("../features/network/pac-server-runtime");
const { defaultPac } = require("../../shared/features/network/proxy-defaults");
const { CoreConfigurationService } = require("../features/clash-core/core-configuration-service");
const { createGeoipRuntime } = require("../features/clash-core/geoip-runtime");
const { createTranslator } = require("../../shared/core/i18n/language");
const { createOperationActivity } = require("../../shared/core/native/operation-activity");
const { createProfileDirectoryRestart } = require("../features/settings/profile-directory-restart");

/**
 * @typedef {{ipcMain:import("../core/native/authorized-ipc").MainIpcTransport,
 * app:Pick<import("electron").App,"getPath"|"isPackaged"|"once"|"relaunch"|"quit">,
 * getMainWindow:()=>{webContents:import("../features/profiles/profile-files-service").ProfileEvent["sender"] & import("../core/native/ipc-sender").RendererTarget}|null|undefined,
 * fs:typeof import("node:fs"),path:typeof import("node:path"),
 * yaml:typeof import("yaml"),
 * filesPath?:string,getPort:(options?:{host:string})=>Promise<number>,uuid:()=>string,
 * Koa?:typeof import("koa"),dialog:import("electron").Dialog,shell:import("electron").Shell,
 * axios?:import("axios").AxiosStatic,zlib:typeof import("node:zlib"),tarStream:typeof import("tar-stream"),
 * logger:{warn?:(message:string)=>void},
 * onLogRetention?:(home:string,days:number)=>void,
 * activity?:ReturnType<typeof createOperationActivity>,platform?:NodeJS.Platform,arch?:string,
 * getLanguage?:()=>ReturnType<typeof createTranslator>}} RepositoryIpcDependencies
 */
/** @param {RepositoryIpcDependencies} dependencies */
function registerRepositoryIpc({
    ipcMain,
    app,
    getMainWindow,
    fs,
    path,
    yaml,
    filesPath,
    getPort,
    uuid,
    Koa,
    dialog,
    shell,
    axios,
    zlib,
    tarStream,
    logger,
    onLogRetention,
    activity = createOperationActivity(),
    platform = process.platform,
    arch = process.arch,
    getLanguage = () => createTranslator(1)
}) {
    const settings = createSettingsRepository({ fs, path, yaml });
    const profiles = createProfilesRepository({ fs, path, yaml });
    const allowedHomes = [
        path.resolve(app.getPath("home"), ".config", "clash"),
        path.resolve(app.getPath("exe"), "..", "data")
    ];
    const settingsService = new SettingsRepositoryService({
        fs,
        path,
        platform,
        allowedHomes,
        repository: settings,
        onLogRetention
    });
    const pacServer = Koa && createPacServerRuntime({ Koa, getPort, defaultPac });
    const watchers = new ProfileFileWatchers({
        files: {
            watch: (folder, changed) => fs.watch(folder, changed),
            stat: (folder, name) => fs.promises.lstat(path.join(folder, name), { bigint: true })
        },
        snapshots: {
            load: (folder) => profiles.loadAsync(folder),
            read: (folder, name) => profiles.read(folder, name)
        },
        notifications: {
            notify: (sender, filename, ...origin) => {
                if ("send" in sender && typeof sender.send === "function")
                    sendToRenderer(
                        /** @type {import("../core/native/ipc-sender").RendererTarget} */ (sender),
                        IPC_CHANNELS.PROFILE_FILES_CHANGED,
                        filename,
                        ...origin
                    );
            }
        }
    });
    const directories = new RepositoryDirectories({
        fs,
        path,
        platform,
        allowedHomes,
        loadSettings: (home) => settings.loadAsync(home)
    });
    const profileFiles = new ProfileFilesService({
        fs,
        path,
        platform,
        directories,
        profiles,
        watchers,
        uuid,
        getMainWindow,
        shell,
        dialog: {
            showOpenDialog: (window, options) =>
                dialog.showOpenDialog(
                    /** @type {import("electron").BaseWindow} */ (window),
                    /** @type {import("electron").OpenDialogOptions} */ (options)
                )
        },
        getLanguage
    });
    const geoipRuntime = axios && createGeoipRuntime({ fs, path, axios, zlib, tarStream });
    if (geoipRuntime && typeof app.once === "function") registerQuitCleanup(app, () => geoipRuntime.dispose());
    /** @param {import("../features/profiles/profile-file-watchers").WatchSender} sender */
    function stopWatcher(sender) {
        return watchers.stop(sender);
    }
    if (typeof app.once === "function")
        registerQuitCleanup(app, () => {
            watchers.dispose().catch(() => {
                /* Process exit is the final native handle cleanup. */
            });
        });
    if (pacServer) registerQuitCleanup(app, () => pacServer.stop());
    const directoryRestart = createProfileDirectoryRestart({
        activity,
        settings,
        fs,
        path,
        app,
        uuid,
        platform,
        stopWatchers: (sender) => {
            if ("isDestroyed" in sender && typeof sender.isDestroyed === "function")
                return stopWatcher(
                    /** @type {import("../features/profiles/profile-file-watchers").WatchSender} */ (sender)
                );
        },
        async resolveHome(value) {
            const home = await directories.home(value);
            await directories.localFile(home, "cfw-settings.yaml");
            return home;
        },
        validateDirectory: (directory, options) =>
            directories.probeProfiles(directory, options, {
                uuid,
                loadProfiles: (folder) => profiles.loadAsync(folder)
            })
    });
    const failures = new RepositoryFailures(logger);
    const profileIndex = new ProfilesRepositoryService({
        getMainWindow,
        fs,
        directories,
        profiles,
        onMutationAccepted: () => profileFiles.indexWriteAccepted()
    });
    ipcMain.handle(IPC_CHANNELS.PROFILES_REPOSITORY, async (event, operation, request = {}) => {
        let release;
        try {
            release = activity.begin();
            return {
                ok: true,
                value: await profileIndex.execute(
                    /** @type {import("../features/profiles/profiles-repository-service").RepositoryEvent} */ (event),
                    /** @type {string} */ (operation),
                    /** @type {import("../features/profiles/profiles-repository-service").RepositoryRequest} */ (
                        request
                    )
                )
            };
        } catch (error) {
            return failures.response(typeof operation === "string" ? operation : "", error);
        } finally {
            release?.();
        }
    });
    ipcMain.handle(IPC_CHANNELS.PROFILE_DIRECTORY, async (event, operation, request = {}) => {
        try {
            const window = getMainWindow();
            if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame)
                throw new Error("Invalid profile directory sender");
            let value;
            const input = /** @type {{home:string,directory:string,reset?:boolean,token:string}} */ (request);
            if (operation === "prepare")
                value = await directoryRestart.prepare(event.sender, input.home, input.directory, input.reset ?? false);
            else if (operation === "commit") value = await directoryRestart.commit(event.sender, input.token);
            else if (operation === "cancel") directoryRestart.cancel(event.sender, input.token);
            else throw new Error("Unsupported profile directory operation");
            return { ok: true, value };
        } catch (error) {
            return {
                ok: false,
                code: error instanceof Error && "code" in error ? error.code : "CFW_PROFILE_DIRECTORY_FAILED"
            };
        }
    });
    ipcMain.handle(IPC_CHANNELS.CFW_REPOSITORY, async (event, operation, request = {}) => {
        let release;
        /** @type {DashboardDocumentLifetime|undefined} */
        let observation;
        try {
            const window = getMainWindow();
            if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame)
                throw new Error("Invalid settings repository sender");
            release = activity.begin();
            if (typeof operation !== "string") throw Error("Invalid settings operation");
            const input = /** @type {Parameters<SettingsRepositoryService["execute"]>[1]} */ (request);
            const owner = window.webContents,
                frame = owner.mainFrame;
            if (operation === "settings-load" && !input.requireReadable) {
                // Track replacement even while the first read is outstanding.
                const document = new DashboardDocumentLifetime(owner, () => document.dispose());
                observation = document;
            }
            return {
                ok: true,
                value: await settingsService.execute(operation, input, () => {
                    // Only a genuinely absent first file retains this observation.
                    const document = observation;
                    if (!document) throw Error("Missing settings document");
                    observation = undefined;
                    return {
                        current: () =>
                            getMainWindow()?.webContents === owner &&
                            owner.mainFrame === frame &&
                            !owner.isDestroyed() &&
                            !document.generation,
                        async warnTemporary() {
                            try {
                                const labels = getLanguage();
                                await nativeDialogs(dialog).showMessageBox(window, {
                                    type: "warning",
                                    message: labels.settingsTemporaryWarning(),
                                    buttons: [labels.ok()]
                                });
                            } catch {
                                logger?.warn?.("Settings saved but temporary file cleanup could not be confirmed");
                            }
                        },
                        dispose: () => document.dispose()
                    };
                })
            };
        } catch (error) {
            return failures.response(typeof operation === "string" ? operation : "", error);
        } finally {
            observation?.dispose();
            release?.();
        }
    });
    ipcMain.handle(IPC_CHANNELS.PROFILE_FILES, async (event, operation, request = {}) => {
        let release;
        try {
            if (operation !== "stop-watch") release = activity.begin();
            return {
                ok: true,
                value: await profileFiles.execute(
                    /** @type {import("../features/profiles/profile-files-service").ProfileEvent} */ (event),
                    /** @type {string} */ (operation),
                    /** @type {import("../features/profiles/profile-files-service").ProfileFileRequest} */ (request)
                )
            };
        } catch (_error) {
            return { ok: false, error: "Profile file operation failed" };
        } finally {
            release?.();
        }
    });
    if (filesPath) {
        const coreConfiguration = new CoreConfigurationService({
            directories,
            getMainWindow,
            filesPath,
            geoipRuntime,
            pacServer,
            platform,
            settings,
            getPort,
            isPackaged: app.isPackaged,
            createConfig: (replaceWintun) =>
                createCoreConfigRepository({
                    fs,
                    path,
                    yaml,
                    platform,
                    arch,
                    uuid,
                    shouldReplaceWintun: async () => replaceWintun
                })
        });
        ipcMain.handle(IPC_CHANNELS.CORE_CONFIG, async (event, operation, request = {}) => {
            let release;
            try {
                release = activity.begin();
                return {
                    ok: true,
                    value: await coreConfiguration.execute(
                        /** @type {import("../features/clash-core/core-configuration-service").ConfigurationEvent} */ (
                            event
                        ),
                        /** @type {string} */ (operation),
                        /** @type {import("../features/clash-core/core-configuration-service").ConfigurationRequest} */ (
                            request
                        )
                    )
                };
            } catch (error) {
                return {
                    ok: false,
                    error: "Core configuration operation failed",
                    code:
                        operation === "start-pac" &&
                        error instanceof Error &&
                        "code" in error &&
                        typeof error.code === "string" &&
                        ["EADDRINUSE", "EACCES"].includes(error.code)
                            ? error.code
                            : undefined
                };
            } finally {
                release?.();
            }
        });
    }
    return {
        closeWatchers: () => watchers.dispose(),
        /** @param {string} home */
        dnsResetForExit: (home) => (activity.isBusy() ? null : settingsService.dnsResetForExit(home)),
        /** @param {import("../core/native/dashboard-document-lifetime").DocumentOwner} sender */
        captureWatcher(sender) {
            const owner = getMainWindow()?.webContents;
            if (owner && owner === sender) return watchers.capture(owner);
        },
        profiles,
        settings,
        authorizeDownload: profileFiles.authorizeDownload.bind(profileFiles)
    };
}

module.exports = { registerRepositoryIpc };
