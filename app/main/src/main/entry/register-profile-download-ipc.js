// @ts-check
"use strict";

const { DashboardDocumentLifetime } = require("../core/native/dashboard-document-lifetime");
const { IPC_CHANNELS } = require("../../shared/core/ipc/contracts");
const { createSettingsRepository } = require("../../shared/features/settings/settings-repository");
const { createProfilesRepository } = require("../../shared/features/profiles/profiles-repository");
const { resolveDownloadPolicy } = require("../../shared/core/network/profile-download-policy");
const { createTranslator } = require("../../shared/core/i18n/language");
const { readBoundedTextAsync } = require("../core/storage/read-bounded-text");
const { ProfileDownloadSnapshot } = require("../features/profiles/profile-download-snapshot");
const { ProfileDownloadJobs } = require("../features/profiles/profile-download-jobs");
const { ProfileDownloadCommit } = require("../features/profiles/profile-download-commit");
const { isDownloadedProfileTime } = require("../features/profiles/profile-files-service");
const { randomUUID } = require("node:crypto");

/** @typedef {import("../features/profiles/profile-download-jobs").DownloadSender & {mainFrame: unknown}} DownloadSender */
/** @typedef {{sender: DownloadSender, senderFrame: unknown}} DownloadEvent */
/** @typedef {import("../features/profiles/profile-download-jobs").DownloadJobDependencies} JobDependencies */
/** @typedef {import("../features/profiles/profile-download-snapshot").SnapshotStorage} SnapshotStorage */
/** @typedef {import("../../shared/core/ipc/contracts").IpcChannel} IpcChannel */
/** @typedef {{handle: (channel: IpcChannel, handler: (event: DownloadEvent, request: unknown) => Promise<unknown>) => unknown, on: (channel: IpcChannel, handler: (event: DownloadEvent, id: unknown) => void) => unknown}} DownloadIpc */
/** @typedef {import("../features/profiles/profile-files-service").PublishedDownload} PublishedDownload */
/** @typedef {(event:import("../features/profiles/profile-files-service").ProfileEvent,home:string,folder:string,time:string,publication:PublishedDownload)=>Promise<void>} DownloadAuthorization */
/**
 * @typedef {{ipcMain: DownloadIpc, app: {getPath: (name: "home" | "exe" | "temp") => string,
 * once: (event: "will-quit", handler: () => void) => unknown},
 * getMainWindow: () => {webContents: DownloadSender} | null | undefined, fs: typeof import("node:fs"),
 * path: typeof import("node:path"), yaml: import("../../shared/features/profiles/profiles-repository").ProfileYaml,
 * forkWorker: (file: string, args: string[], options: {serviceName: string,
 * stdio: "ignore"}) => import("../features/profiles/profile-download-jobs").DownloadWorker, workerPath: string,
 * Notification?: new (options: {title: string, body: string, silent: boolean}) => {show: () => unknown},
 * platform?: string, schedule?: JobDependencies["clock"]["schedule"],
 * cancelTimer?: JobDependencies["clock"]["cancel"], profilesRepository?: import("../../shared/features/profiles/profiles-repository").ProfilesRepository,
 * settingsRepository?: SnapshotStorage["settings"],
 * captureWatcher?:(sender:DownloadSender)=>ReturnType<import("../features/profiles/profile-file-watchers").ProfileFileWatchers["capture"]>,
 * authorizeDownload?:DownloadAuthorization}} ProfileDownloadIpcDependencies
 */

/** @param {unknown} value @param {string} time */
function isNewDownloadResult(value, time) {
    if (!value || typeof value !== "object" || !("result" in value) || !("mutations" in value)) return false;
    const { result, mutations } = value;
    if (
        !result ||
        typeof result !== "object" ||
        !("success" in result) ||
        result.success !== true ||
        !Array.isArray(mutations) ||
        mutations.length !== 1
    )
        return false;
    /** @type {unknown} */
    const mutation = mutations[0];
    if (
        !mutation ||
        typeof mutation !== "object" ||
        !("type" in mutation) ||
        mutation.type !== "APPEND_PROFILE" ||
        !("payload" in mutation) ||
        !mutation.payload ||
        typeof mutation.payload !== "object" ||
        !("profile" in mutation.payload)
    )
        return false;
    const profile = mutation.payload.profile;
    return !!profile && typeof profile === "object" && "time" in profile && profile.time === time;
}

/** @param {ProfileDownloadIpcDependencies} dependencies */
function registerProfileDownloadIpc({
    ipcMain,
    app,
    getMainWindow,
    fs,
    path,
    yaml,
    forkWorker,
    workerPath,
    Notification,
    platform = process.platform,
    schedule = (callback, delay) => setTimeout(callback, delay),
    cancelTimer = (handle) => clearTimeout(/** @type {ReturnType<typeof setTimeout>} */ (handle)),
    profilesRepository = createProfilesRepository({ fs, path, yaml }),
    settingsRepository = createSettingsRepository({ fs, path, yaml }),
    authorizeDownload,
    captureWatcher
}) {
    const commit = new ProfileDownloadCommit({ fs, path, profiles: profilesRepository });
    let disposed = false;
    /** @type {Map<string,object>} */
    const latest = new Map();
    /** @type {Map<unknown,{sender:DownloadSender,cancelled:boolean}>} */
    const pending = new Map();
    const snapshot = new ProfileDownloadSnapshot({
        paths: path,
        storage: {
            realpath: (file) => fs.promises.realpath(file),
            settings: settingsRepository,
            profiles: profilesRepository,
            readText: (file) => readBoundedTextAsync({ fs, file })
        },
        serialization: { parse: (source) => yaml.parse(source) },
        environment: {
            homes: [
                path.resolve(app.getPath("home"), ".config", "clash"),
                path.resolve(app.getPath("exe"), "..", "data")
            ],
            tempDirectory: app.getPath("temp"),
            platform
        },
        policy: {
            timeout: (settings, url) => resolveDownloadPolicy({ settings, yaml, url }).workerTimeout,
            timeoutMessage: (language) => String(createTranslator(language).t("profileProcessingTimedOut", {}))
        }
    });
    const jobs = new ProfileDownloadJobs({
        worker: { start: () => forkWorker(workerPath, [], { serviceName: "CFW profile parsers", stdio: "ignore" }) },
        clock: { schedule: (callback, delay) => schedule(callback, delay), cancel: (handle) => cancelTimer(handle) },
        lifetime: {
            subscribe(sender, retire) {
                const lifetime = new DashboardDocumentLifetime(sender, retire);
                return () => lifetime.dispose();
            }
        },
        notifications: {
            display: (message) => {
                if (Notification)
                    new Notification({
                        title: String(message.title || ""),
                        body: String(message.body || ""),
                        silent: message.silent !== false
                    }).show();
            }
        }
    });
    /** @param {DownloadEvent} event */
    const authorized = (event) => {
        const window = getMainWindow();
        return Boolean(
            window && event.sender === window.webContents && event.senderFrame === window.webContents.mainFrame
        );
    };
    /** @param {DownloadEvent} event */
    function authorize(event) {
        if (!authorized(event)) throw Error("Invalid profile download sender");
    }
    ipcMain.handle(IPC_CHANNELS.PROFILE_DOWNLOAD, (event, request) => {
        authorize(event);
        const saved = snapshot.validate(request);
        const id = request && typeof request === "object" && "id" in request ? request.id : undefined;
        if (disposed || typeof id !== "number" || !Number.isSafeInteger(id) || id < 1 || pending.has(id))
            throw Error("Invalid profile download job");
        const ticket = { sender: event.sender, cancelled: false };
        const key = saved.time ? JSON.stringify([saved.home, saved.time]) : "";
        if (key) latest.set(key, ticket);
        pending.set(id, ticket);
        return (async () => {
            try {
                const time = `${Date.now()}-${randomUUID()}.yml`;
                /** @type {import("../features/profiles/profile-download-snapshot").WorkerProfileSnapshot | undefined} */
                let prepared;
                /** @type {unknown} */
                let savedHeaders;
                const raw = await jobs.start(
                    event.sender,
                    id,
                    async (current) => {
                        prepared = await snapshot.read(saved, current);
                        savedHeaders = prepared.payload.app.profiles.files.find(
                            (file) => file.time === saved.time
                        )?.headers;
                        return { ...prepared, payload: { ...prepared.payload, profileTime: time } };
                    },
                    () => authorized(event)
                );
                const current = () =>
                    !disposed && !ticket.cancelled && authorized(event) && (!key || latest.get(key) === ticket);
                if (!current())
                    throw Object.assign(Error("Profile download cancelled"), { code: "CFW_PROFILE_TARGET_CHANGED" });
                const folder = prepared?.payload.app.profilesPath;
                /** @type {PublishedDownload|undefined} */
                let publication;
                const result = folder
                    ? await commit.commit(
                          {
                              ...saved,
                              savedHeaders,
                              // Returning to the route can replace the native
                              // subscription while this document is downloading.
                              onPublishing: (name, stat, digest) => {
                                  if (!current()) return;
                                  if (!saved.time && name === time) publication = { stat, digest };
                                  else if (saved.time)
                                      captureWatcher?.(event.sender)?.(folder, name, {
                                          stat,
                                          digest,
                                          kind: "download"
                                      });
                              }
                          },
                          folder,
                          time,
                          raw,
                          current,
                          () => snapshot.verifyFolder(saved, folder)
                      )
                    : raw;
                if (
                    authorizeDownload &&
                    prepared &&
                    publication &&
                    current() &&
                    isDownloadedProfileTime(time) &&
                    isNewDownloadResult(result, time)
                ) {
                    try {
                        await authorizeDownload(
                            /** @type {import("../features/profiles/profile-files-service").ProfileEvent} */ (event),
                            prepared.payload.app.clashPath,
                            prepared.payload.app.profilesPath,
                            time,
                            publication
                        );
                    } catch (_unavailable) {
                        // An unavailable file identity cannot authorize later deletion.
                    }
                }
                return result;
            } finally {
                if (pending.get(id) === ticket) pending.delete(id);
                if (key && latest.get(key) === ticket) latest.delete(key);
            }
        })();
    });
    ipcMain.on(IPC_CHANNELS.PROFILE_DOWNLOAD_CANCEL, (event, id) => {
        authorize(event);
        const ticket = pending.get(id);
        if (ticket?.sender === event.sender) ticket.cancelled = true;
        jobs.cancel(event.sender, id);
    });
    function dispose() {
        disposed = true;
        return jobs.dispose();
    }
    app.once("will-quit", dispose);
    return { dispose };
}

module.exports = { registerProfileDownloadIpc };
