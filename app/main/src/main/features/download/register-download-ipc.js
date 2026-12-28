// @ts-check
"use strict";
const { registerQuitCleanup } = require("../../core/native/quit-cleanup");
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { sendToRenderer } = require("../../core/native/ipc-sender");
const { DashboardDocumentLifetime } = require("../../core/native/dashboard-document-lifetime");
const { config: releaseConfig } = require("../../../shared/core/release/release-info");
/**
 * @typedef {(event:{preventDefault?:()=>void},item:DownloadItem,owner:DownloadOwner)=>void} DownloadListener
 * @typedef {{on:(name:'will-download',listener:DownloadListener)=>unknown,
 * removeListener?:(name:'will-download',listener:DownloadListener)=>unknown}} DownloadSession
 * @typedef {import('../../core/native/dashboard-document-lifetime').DocumentOwner &
 * import('../../core/native/ipc-sender').RendererTarget & {mainFrame:unknown,isDestroyed:()=>boolean,
 * downloadURL:(url:string)=>void,session:DownloadSession}} DownloadOwner
 */
/**
 * @typedef {{getURLChain:()=>string[],setSavePath:(file:string)=>void,isPaused:()=>boolean,
 * getReceivedBytes:()=>number,getTotalBytes:()=>number,on:(name:'updated',listener:(event:unknown,
 * state:string)=>void)=>unknown,once:(name:'done',listener:(event:unknown,state:string)=>void)=>unknown,
 * cancel?:()=>void}} DownloadItem
 */
/** @typedef {{owner:DownloadOwner,frame:unknown,document:DashboardDocumentLifetime,generation:number,url:string,target:string,directory?:DownloadDirectory,retired:boolean,requested?:boolean,startTimer?:ReturnType<typeof setTimeout>,completed?:boolean,item?:DownloadItem}} DownloadRequest */
/**
 * @typedef {{getMainWindow:()=>{webContents:DownloadOwner}|null|undefined,app:{getPath:(name:'temp')=>string,
 * once?:(name:'will-quit',listener:()=>void)=>unknown},fs:Pick<typeof import('node:fs'),'promises'>,
 * path:typeof import('node:path'),platform?:string,schedule?:(callback:()=>void,
 * delay:number)=>ReturnType<typeof setTimeout>,
 * cancelTimer?:(timer:ReturnType<typeof setTimeout>)=>void}} DownloadDependencies
 */

/** Restricts updater downloads to the maintained repository's native installers. */
class ReleaseDownloadPolicy {
    /** @param {string} platform */
    constructor(platform) {
        this.extension = platform === "darwin" ? ".dmg" : ".exe";
    }
    /** @param {unknown} value */
    url(value) {
        if (typeof value !== "string") throw Error("Unsupported update source");
        const url = new URL(value),
            segments = url.pathname.split("/");
        if (
            url.protocol !== "https:" ||
            url.hostname !== "github.com" ||
            url.port ||
            url.username ||
            url.password ||
            `${segments[1]}/${segments[2]}` !== releaseConfig.repository ||
            segments[3] !== "releases" ||
            segments[4] !== "download" ||
            segments.length !== 7 ||
            !segments[5] ||
            !segments[6].endsWith(this.extension)
        )
            throw Error("Unsupported update source");
        return url.href;
    }
}

/** Failed downloads may leave Chromium's partial file. Never recursively
 * remove a directory that could contain other download or user data. */
class DownloadDirectory {
    /** @param {DownloadDependencies} dependencies @param {string} folder @param {string} extension @param {import("node:fs").BigIntStats} identity */
    constructor({ fs, path }, folder, extension, identity) {
        this.fs = fs.promises;
        this.folder = folder;
        this.identity = identity;
        this.target = path.join(folder, `cfw-update${extension}`);
    }
    /** @type {Map<string,import("node:fs").BigIntStats>} */
    #files = new Map();
    /** @type {Map<string,Promise<void>>} */
    #observations = new Map();
    /** @type {Promise<void>|undefined} */
    #discarding;
    observe() {
        for (const file of [this.target, this.target + ".crdownload"]) {
            if (this.#files.has(file) || this.#observations.has(file)) continue;
            const observation = this.fs
                .lstat(file, { bigint: true })
                .then(
                    (stat) => {
                        if (stat.isFile() && !stat.isSymbolicLink()) this.#files.set(file, stat);
                    },
                    () => {
                        /* Missing or unreadable files cannot be attributed to this download. */
                    }
                )
                .finally(() => this.#observations.delete(file));
            this.#observations.set(file, observation);
        }
    }
    async discard() {
        if (!this.#discarding) this.#discarding = this.#discard();
        return this.#discarding;
    }
    async #discard() {
        try {
            await Promise.all(this.#observations.values());
            const current = await this.fs.lstat(this.folder, { bigint: true });
            if (
                !current.isDirectory() ||
                current.isSymbolicLink() ||
                current.dev !== this.identity.dev ||
                current.ino !== this.identity.ino
            ) {
                process.emitWarning("Update download directory identity changed", { code: "CFW_UPDATE_CLEANUP" });
                return;
            }
            for (const [file, identity] of this.#files) {
                let stat;
                try {
                    stat = await this.fs.lstat(file, { bigint: true });
                } catch (error) {
                    if (error instanceof Error && "code" in error && error.code === "ENOENT") continue;
                    throw error;
                }
                // A replaced file belongs to another writer. Leave it untouched.
                if (stat.isFile() && !stat.isSymbolicLink() && stat.dev === identity.dev && stat.ino === identity.ino)
                    await this.fs.unlink(file);
                else process.emitWarning("Update download file identity changed", { code: "CFW_UPDATE_CLEANUP" });
            }
            await this.fs.rmdir(this.folder);
        } catch (error) {
            // Cancellation and the native done event can both request cleanup.
            // A nonempty directory may contain a file this request does not own.
            if (error instanceof Error && "code" in error && error.code === "ENOENT") return;
            process.emitWarning("Could not release a private update download", { code: "CFW_UPDATE_CLEANUP" });
        }
    }
}

const START_TIMEOUT_MS = 30000;
const LATE_EVENT_GRACE_MS = 60000;

/** Owns private targets and native events for each requesting dashboard document. */
class UpdateDownloads {
    /** @type {DownloadRequest|undefined} */ #pending;
    /** @type {Set<DownloadRequest>} */ #active = new Set();
    /** @type {WeakMap<DownloadOwner,DashboardDocumentLifetime>} */ #documents = new WeakMap();
    /** @type {Set<{owner:DownloadOwner,url:string,timer:ReturnType<typeof setTimeout>}>} */
    #late = new Set();
    #closed = false;
    /** @type {DownloadOwner["session"]|undefined} */ #session;
    /** @param {DownloadDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
        this.policy = new ReleaseDownloadPolicy(dependencies.platform || process.platform);
        this.#session = dependencies.getMainWindow()?.webContents.session;
        this.#session?.on("will-download", this.#willDownload);
    }
    /** @param {import('../../core/native/authorized-ipc').MainIpcEvent} event @param {unknown} value @param {unknown[]} destinations */
    start(event, value, destinations = []) {
        const owner = this.dependencies.getMainWindow()?.webContents;
        if (!owner || event?.sender !== owner || event.senderFrame !== owner.mainFrame)
            throw Error("Invalid download sender");
        if (destinations.length || this.#pending || this.#closed) throw Error("Invalid download request");
        const url = this.policy.url(value);
        // Native events carry the owner and URL, so a retry must wait until a
        // retired request's late event has been consumed or its grace period ends.
        if (this.#late.size >= 64 || [...this.#late].some((entry) => entry.owner === owner && entry.url === url))
            throw Error("Previous download is still retiring");
        let document = this.#documents.get(owner);
        if (!document) {
            document = new DashboardDocumentLifetime(owner, () => {
                for (const request of [...this.#active]) if (request.owner === owner) this.#retire(request);
            });
            this.#documents.set(owner, document);
        }
        /** @type {DownloadRequest} */
        const request = {
            owner,
            frame: owner.mainFrame,
            document,
            generation: document.generation,
            url,
            target: "",
            retired: false
        };
        this.#pending = request;
        this.#active.add(request);
        return this.#allocate(request);
    }
    /** @param {DownloadRequest} request */
    #current(request) {
        return (
            !this.#closed &&
            !request.retired &&
            this.dependencies.getMainWindow()?.webContents === request.owner &&
            request.owner.mainFrame === request.frame &&
            request.document.generation === request.generation &&
            !request.owner.isDestroyed()
        );
    }
    /** @param {DownloadRequest} request */
    async #allocate(request) {
        const { fs, path, app } = this.dependencies;
        try {
            const directory = await fs.promises.mkdtemp(path.join(app.getPath("temp"), "cfw-update-"));
            let identity;
            try {
                identity = await fs.promises.lstat(directory, { bigint: true });
            } catch (error) {
                // Without an identity the directory cannot safely be removed.
                throw error;
            }
            if (!identity.isDirectory() || identity.isSymbolicLink()) throw Error("Invalid download directory");
            request.directory = new DownloadDirectory(this.dependencies, directory, this.policy.extension, identity);
            if (!this.#current(request)) throw Error("Download document was replaced");
            request.target = request.directory.target;
            request.startTimer = this.#schedule(() => {
                request.startTimer = undefined;
                if (this.#pending !== request) return;
                this.#publish(request, "failed", "timeout");
                this.#retire(request);
            }, START_TIMEOUT_MS);
            request.requested = true;
            try {
                request.owner.downloadURL(request.url);
            } catch (error) {
                request.requested = false;
                throw error;
            }
            return request.target;
        } catch (error) {
            this.#retire(request, false);
            await request.directory?.discard();
            throw error;
        }
    }
    /** @param {()=>void} callback @param {number} delay */
    #schedule(callback, delay) {
        const timer = (this.dependencies.schedule || setTimeout)(callback, delay);
        // A late native event guard must not keep the application alive on quit.
        timer.unref?.();
        return timer;
    }
    /** @param {ReturnType<typeof setTimeout>} timer */
    #cancel(timer) {
        (this.dependencies.cancelTimer || clearTimeout)(timer);
    }
    #stopTimer() {
        const request = this.#pending;
        if (request?.startTimer !== undefined) {
            this.#cancel(request.startTimer);
            request.startTimer = undefined;
        }
    }
    #detachIfClosed() {
        if (this.#closed && !this.#late.size) {
            this.#session?.removeListener?.("will-download", this.#willDownload);
            this.#session = undefined;
        }
    }
    /** @param {{preventDefault?:()=>void}} event @param {DownloadItem} item @param {DownloadOwner} owner */
    #willDownload = (event, item, owner) => {
        const url = item.getURLChain()[0];
        const late = [...this.#late].find((entry) => entry.owner === owner && entry.url === url);
        if (late) {
            event.preventDefault?.();
            this.#cancel(late.timer);
            this.#late.delete(late);
            this.#detachIfClosed();
            return;
        }
        this.#accept(item, owner);
    };
    /** @param {DownloadItem} item @param {DownloadOwner} owner */
    #accept(item, owner) {
        const request = this.#pending;
        // Another window's download cannot consume this private save target.
        if (!request || !request.target || owner !== request.owner || item.getURLChain()[0] !== request.url) return;
        if (!this.#current(request)) {
            this.#retire(request);
            return;
        }
        this.#stopTimer();
        this.#pending = undefined;
        request.item = item;
        let sawProgress = false;
        item.on("updated", (_event, state) => {
            if (request.retired) return;
            sawProgress = true;
            if (this.#current(request)) request.directory?.observe();
            if (state === "interrupted") this.#publish(request, "interrupted");
            else if (state === "progressing")
                this.#publish(
                    request,
                    item.isPaused() ? "paused" : "downloading",
                    item.getReceivedBytes() / item.getTotalBytes()
                );
        });
        item.once("done", (_event, state) => {
            request.completed = state === "completed";
            // Chromium can finish or cancel before emitting any progress.
            if (!request.completed && !sawProgress && savePathAccepted) request.directory?.observe();
            if (request.completed) this.#publish(request, "completed");
            else this.#publish(request, "failed", state);
            if (!request.completed) void request.directory?.discard();
            this.#active.delete(request);
            request.retired = true;
        });
        let savePathAccepted = false;
        try {
            item.setSavePath(request.target);
            savePathAccepted = true;
        } catch {
            this.#publish(request, "failed", "interrupted");
            this.#retire(request);
            // setSavePath failed, so the private directory has no known output.
            void request.directory?.discard();
        }
    }
    /** @param {DownloadRequest} request @param {...unknown} args */
    #publish(request, ...args) {
        if (!this.#current(request)) {
            this.#retire(request);
            return;
        }
        try {
            sendToRenderer(request.owner, IPC_CHANNELS.DOWNLOAD, ...args);
        } catch (_closed) {
            this.#retire(request);
        }
    }
    /** @param {DownloadRequest} request @param {boolean} [discard] */
    #retire(request, discard = true) {
        if (request.retired) return;
        request.retired = true;
        this.#active.delete(request);
        if (this.#pending === request) {
            this.#stopTimer();
            this.#pending = undefined;
            if (request.requested && !request.item) {
                const late = {
                    owner: request.owner,
                    url: request.url,
                    timer: this.#schedule(() => {
                        this.#late.delete(late);
                        this.#detachIfClosed();
                    }, LATE_EVENT_GRACE_MS)
                };
                this.#late.add(late);
            }
        }
        try {
            if (!request.completed) request.item?.cancel?.();
        } catch (_closed) {
            /* The native session is already closed. */
        }
        // The native done event owns cleanup once a download has started.
        // It may still complete successfully after cancellation was requested.
        if (discard && !request.item && !request.completed) void request.directory?.discard();
    }
    close() {
        if (this.#closed) return;
        this.#closed = true;
        for (const request of [...this.#active]) this.#retire(request);
        this.#detachIfClosed();
    }
}
/** @param {DownloadDependencies & {ipcMain:Pick<import('../../core/native/authorized-ipc').MainIpcTransport,'handle'>}} dependencies */
function registerDownloadIpc(dependencies) {
    const downloads = new UpdateDownloads(dependencies);
    dependencies.ipcMain.handle(IPC_CHANNELS.START_DOWNLOAD, (event, value, ...destinations) =>
        downloads.start(event, value, destinations)
    );
    if (dependencies.app.once) registerQuitCleanup(dependencies.app, () => downloads.close());
    return downloads;
}
module.exports = { registerDownloadIpc, UpdateDownloads, ReleaseDownloadPolicy };
