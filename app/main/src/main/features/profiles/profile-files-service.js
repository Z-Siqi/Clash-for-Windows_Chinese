// @ts-check
"use strict";
const { FileOperationQueue } = require("../../core/storage/file-operation-queue");
const { DashboardDocumentLifetime } = require("../../core/native/dashboard-document-lifetime");
const { writeAtomicAsync } = require("../../../shared/core/storage/atomic-file");
const { readBoundedTextAsync } = require("../../core/storage/read-bounded-text");

/** @typedef {import('../../../shared/features/profiles/profiles-repository').ProfileList} ProfileList */
/** @typedef {import('../../core/native/authorized-ipc').MainIpcEvent & {sender:import('./profile-file-watchers').WatchSender & import('../../core/native/dashboard-document-lifetime').DocumentOwner & {mainFrame:unknown}}} ProfileEvent */
/** @typedef {{home:string,profilesPath:string,time:string,source?:string,sourceTime?:string}} ProfileFileRequest */
/**
 * @typedef {{fs:typeof import('node:fs'),path:typeof import('node:path'),
 * directories:import('../../core/storage/repository-directories').RepositoryDirectories,
 * profiles:{loadAsync:(folder:string)=>Promise<ProfileList>,cleanup:(folder:string,action:(profiles:ProfileList,
 * canDelete:()=>boolean)=>Promise<number>)=>Promise<number>},
 * watchers:import('./profile-file-watchers').ProfileFileWatchers,uuid:()=>string,
 * getMainWindow:()=>{webContents:ProfileEvent['sender']}|null|undefined,
 * shell:{openPath:(file:string)=>Promise<string>,showItemInFolder:(file:string)=>unknown},
 * dialog:{showOpenDialog:(window:unknown,options:object)=>Promise<{canceled:boolean,filePaths:string[]}>},
 * getLanguage:()=>{import:()=>string,open:()=>string}}} ProfileFilesDependencies
 */

/** @param {unknown} time @returns {time is string} */
function isDownloadedProfileTime(time) {
    return (
        typeof time === "string" && /^\d{13}-[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}\.yml$/i.test(time)
    );
}

/** Owns profile content, diff files and watcher lifetimes within authorized roots. */
class ProfileFilesService {
    #content = new FileOperationQueue();
    #indexGeneration = 0;
    /** @type {Map<string,{sender:ProfileEvent["sender"],file:string,expires:number,dev:bigint,ino:bigint,size:bigint,mtimeNs:bigint}>} */
    #downloads = new Map();
    indexWriteAccepted() {
        this.#indexGeneration++;
    }
    /** @type {WeakMap<ProfileEvent['sender'],import('../../core/native/dashboard-document-lifetime').DashboardDocumentLifetime>} */
    #documents = new WeakMap();
    /** @param {ProfileFilesDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
    }
    /**
     * Called only by the download job owner with the name minted for that job.
     * A failed identity check leaves the file untouched.
     * @param {ProfileEvent} event @param {string} home @param {string} profilesPath @param {string} time
     */
    async authorizeDownload(event, home, profilesPath, time) {
        const current = this.#request(event);
        if (!isDownloadedProfileTime(time)) return;
        const { directories, fs, path } = this.dependencies;
        const folder = await directories.profiles(await directories.home(home), profilesPath);
        const file = await this.#file(folder, time);
        const stat = await fs.promises.lstat(file, { bigint: true });
        const resolved = await fs.promises.realpath(file);
        current();
        if (
            !stat.isFile() ||
            stat.isSymbolicLink() ||
            directories.normalize(resolved) !== directories.normalize(path.resolve(file))
        )
            return;
        const now = Date.now();
        for (const [key, value] of this.#downloads) if (value.expires <= now) this.#downloads.delete(key);
        while (this.#downloads.size >= 64) {
            const first = this.#downloads.keys().next().value;
            if (first === undefined) break;
            this.#downloads.delete(first);
        }
        this.#downloads.set(directories.normalize(file), {
            sender: event.sender,
            file,
            expires: now + 120000,
            dev: stat.dev,
            ino: stat.ino,
            size: stat.size,
            mtimeNs: stat.mtimeNs
        });
    }
    /** @param {ProfileEvent} event */
    #request(event) {
        const owner = this.dependencies.getMainWindow()?.webContents;
        if (!owner || event.sender !== owner || event.senderFrame !== owner.mainFrame)
            throw Error("Invalid profile file sender");
        let document = this.#documents.get(owner);
        if (!document) {
            document = new DashboardDocumentLifetime(owner, () => {
                this.dependencies.watchers.stop(owner).catch(() => {
                    /* Process exit retries native watcher cleanup. */
                });
            });
            this.#documents.set(owner, document);
        }
        const generation = document.generation,
            frame = owner.mainFrame;
        return () => {
            if (
                this.dependencies.getMainWindow()?.webContents !== owner ||
                owner.mainFrame !== frame ||
                owner.isDestroyed() ||
                document.generation !== generation
            )
                throw Error("Profile document was replaced");
        };
    }
    /** @param {string} folder @param {unknown} name */
    async #file(folder, name) {
        if (typeof name !== "string" || name === "list.yml" || !/^[\w-]+(?:\.(?:base|change))?\.ya?ml$/.test(name))
            throw Error("Invalid profile filename");
        return this.dependencies.directories.localFile(folder, name);
    }
    /** @param {string} folder @param {unknown} source @param {()=>void} assertCurrent */
    async #create(folder, source, assertCurrent) {
        if (typeof source !== "string" || source.length > 33554432) throw Error("Invalid profile source");
        const { fs, path, uuid } = this.dependencies;
        const time = `${Date.now()}-${uuid()}.yml`;
        const file = await this.#file(folder, time);
        assertCurrent();
        await writeAtomicAsync({ fs, path, file, content: source });
        return time;
    }
    /** @param {string} folder @param {string} time @param {()=>void} assertCurrent @param {ProfileEvent["sender"]} sender */
    async #discardDownload(folder, time, assertCurrent, sender) {
        // Only names minted by the download worker are eligible for cleanup.
        if (!isDownloadedProfileTime(time)) throw Error("Invalid downloaded profile filename");
        const { fs, path, profiles } = this.dependencies;
        const generation = this.#indexGeneration;
        return this.#content.run(async () => {
            const file = await this.#file(folder, time);
            const key = this.dependencies.directories.normalize(path.resolve(file));
            return {
                key,
                action: () =>
                    profiles
                        .cleanup(folder, async (list, canDelete) => {
                            const grant = this.#downloads.get(key);
                            if (!grant || grant.sender !== sender || grant.expires <= Date.now()) {
                                if (grant?.expires && grant.expires <= Date.now()) this.#downloads.delete(key);
                                return 0;
                            }
                            if (list.files.some((profile) => profile.time === time)) {
                                this.#downloads.delete(key);
                                return 0;
                            }
                            let stat;
                            try {
                                stat = await fs.promises.lstat(file, { bigint: true });
                            } catch (error) {
                                if (error instanceof Error && "code" in error && error.code === "ENOENT") return 0;
                                throw error;
                            }
                            if (
                                !stat.isFile() ||
                                stat.isSymbolicLink() ||
                                stat.dev !== grant.dev ||
                                stat.ino !== grant.ino ||
                                stat.size !== grant.size ||
                                stat.mtimeNs !== grant.mtimeNs ||
                                !canDelete() ||
                                generation !== this.#indexGeneration
                            )
                                return 0;
                            // The grant covers one directory entry. Profile names exclude
                            // short-name aliases, but case variants can refer to this file.
                            if (
                                stat.nlink !== 1n ||
                                stat.ino === 0n ||
                                list.files.some((entry) => entry.time.toLowerCase() === time.toLowerCase())
                            )
                                return 0;
                            if (!canDelete() || generation !== this.#indexGeneration) return 0;
                            assertCurrent();
                            await fs.promises.unlink(file);
                            this.#downloads.delete(key);
                            return 1;
                        })
                        .then((count) => count === 1)
            };
        });
    }
    /** @param {'read-profile'|'write-profile'} operation @param {ProfileFileRequest} request @param {()=>void} assertCurrent */
    #profileContent(operation, request, assertCurrent) {
        const { fs, path, directories, profiles } = this.dependencies;
        const source = operation === "write-profile" ? this.#source(request.source) : undefined;
        return this.#content.run(async () => {
            const home = await directories.home(request.home),
                folder = await directories.profiles(home, request.profilesPath);
            const list = await profiles.loadAsync(folder);
            if (!list.files.some((profile) => profile.time === request.time)) throw Error("Unknown profile");
            const file = await this.#file(folder, request.time);
            let canonical = file;
            try {
                canonical = await fs.promises.realpath(file);
            } catch (error) {
                if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
            }
            assertCurrent();
            return {
                key: directories.normalize(path.resolve(canonical)),
                action: async () => {
                    assertCurrent();
                    if (source === undefined) return fs.promises.readFile(file, "utf8");
                    const current = await profiles.loadAsync(folder);
                    if (!current.files.some((profile) => profile.time === request.time)) throw Error("Unknown profile");
                    assertCurrent();
                    await writeAtomicAsync({ fs, path, file, content: source });
                    return undefined;
                }
            };
        });
    }
    /** @param {ProfileEvent} event @param {string} operation @param {ProfileFileRequest} request */
    async execute(event, operation, request) {
        const assertCurrent = this.#request(event);
        const { fs, path, directories, profiles, watchers, shell, dialog, getLanguage } = this.dependencies;
        if (operation === "stop-watch") {
            await watchers.stop(event.sender);
            return undefined;
        }
        if (
            ![
                "open-directory",
                "watch",
                "read-profile",
                "write-profile",
                "discard-download",
                "create-local",
                "import-dialog",
                "delete-profile",
                "open-profile",
                "reveal-profile",
                "read-diff",
                "initialize-diff",
                "write-diff",
                "delete-diff",
                "modification-times"
            ].includes(operation)
        )
            throw Error("Unsupported profile file operation");
        if (operation === "read-profile" || operation === "write-profile")
            return this.#profileContent(operation, request, assertCurrent);
        const home = await directories.home(request.home);
        const folder = await directories.profiles(home, request.profilesPath);
        assertCurrent();
        if (operation === "discard-download")
            return this.#discardDownload(folder, request.time, assertCurrent, event.sender);
        if (operation === "open-directory") return shell.openPath(folder);
        if (operation === "watch") {
            await watchers.start(event.sender, folder);
            assertCurrent();
            return undefined;
        }
        const list = await profiles.loadAsync(folder);
        assertCurrent();
        if (operation === "create-local") {
            let source = request.source;
            if (source === undefined) {
                const selected = request.sourceTime || list.files[list.index]?.time;
                if (selected && list.files.some((profile) => profile.time === selected))
                    source = await fs.promises.readFile(await this.#file(folder, selected), "utf8");
                else if (request.sourceTime) throw Error("Unknown source profile");
                else source = await fs.promises.readFile(await directories.localFile(home, "config.yaml"), "utf8");
            }
            return this.#create(folder, source, assertCurrent);
        }
        if (operation === "import-dialog") {
            const result = await dialog.showOpenDialog(this.dependencies.getMainWindow(), {
                title: getLanguage().import(),
                buttonLabel: getLanguage().open(),
                properties: ["openFile"],
                filters: [{ name: "YAML", extensions: ["yml", "yaml"] }]
            });
            assertCurrent();
            const imported = [];
            if (!result.canceled)
                for (const file of result.filePaths) {
                    const name = path.basename(file);
                    if (list.files.some((profile) => profile.url === "" && profile.name === name)) continue;
                    imported.push({
                        time: await this.#create(folder, await readBoundedTextAsync({ fs, file }), assertCurrent),
                        name,
                        url: "",
                        selected: []
                    });
                }
            return imported;
        }
        if (operation === "modification-times") {
            /** @type {Record<string,number>} */ const times = {};
            for (const profile of list.files) {
                try {
                    times[profile.time] = (await fs.promises.stat(await this.#file(folder, profile.time))).mtimeMs;
                } catch (_error) {
                    times[profile.time] = 0;
                }
            }
            return times;
        }
        if (!list.files.some((profile) => profile.time === request.time)) throw Error("Unknown profile");
        const file = await this.#file(folder, request.time);
        assertCurrent();
        if (operation === "open-profile") return shell.openPath(file);
        if (operation === "reveal-profile") {
            shell.showItemInFolder(file);
            return undefined;
        }
        const stem = request.time.replace(/\.ya?ml$/, "");
        const base = await this.#file(folder, `${stem}.base.yml`),
            change = await this.#file(folder, `${stem}.change.yml`);
        if (operation === "read-diff") {
            try {
                return {
                    initialized: true,
                    base: await fs.promises.readFile(base, "utf8"),
                    change: await fs.promises.readFile(change, "utf8")
                };
            } catch (error) {
                if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
                return { initialized: false };
            }
        }
        if (operation === "initialize-diff") {
            const source = await fs.promises.readFile(file, "utf8");
            for (const target of [base, change]) {
                assertCurrent();
                await writeAtomicAsync({ fs, path, file: target, content: source });
            }
            return { initialized: true, base: source, change: source };
        }
        if (operation === "write-diff") {
            const source = this.#source(request.source);
            assertCurrent();
            await writeAtomicAsync({ fs, path, file: change, content: source });
            return undefined;
        }
        for (const target of operation === "delete-profile" ? [file, base, change] : [base, change]) {
            assertCurrent();
            try {
                await fs.promises.unlink(target);
            } catch (error) {
                if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
            }
        }
        return undefined;
    }
    /** @param {unknown} source @returns {string} */
    #source(source) {
        if (typeof source !== "string" || source.length > 33554432) throw Error("Invalid profile source");
        return source;
    }
}
module.exports = { ProfileFilesService, isDownloadedProfileTime };
