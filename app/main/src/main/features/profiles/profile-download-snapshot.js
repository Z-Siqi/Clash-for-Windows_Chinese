// @ts-check
"use strict";
const { profileSourceDigest } = require("../../../shared/core/storage/profile-source-digest");

/** @typedef {import("../../../shared/features/profiles/profiles-repository").ProfileList} ProfileList */
/** @typedef {Record<string, unknown>} SavedSettings */
/** @typedef {{home: string, url: string, headersString: string, language: 0 | 1, time?:string, headersDigest?:string}} SnapshotRequest */
/**
 * @typedef {{payload: {type: "download", url: string, headersString: string, profileTime?:string,
 * targetTime?:string, app: {clashPath: string, profilesPath: string, profiles: ProfileList,
 * settings: SavedSettings, confData: unknown}, language: 0 | 1, logPath: string}, workerTimeout: number,
 * notifications: boolean, timeoutResult: {result: {success: false, message: string, code:string},
 * mutations: unknown[]}}} WorkerProfileSnapshot
 */
/** @typedef {{realpath: (file: string) => Promise<string>, settings: {loadAsync: (home: string) => Promise<SavedSettings>}, profiles: {loadAsync: (folder: string) => Promise<ProfileList>}, readText: (file: string) => Promise<string>}} SnapshotStorage */
/**
 * @typedef {{paths: Pick<typeof import("node:path"), "resolve" | "join" | "dirname">, storage: SnapshotStorage,
 * serialization: {parse: (source: string) => unknown}, environment: {homes: string[], tempDirectory: string,
 * platform: string}, policy: {timeout: (settings: SavedSettings, url: string) => number,
 * timeoutMessage: (language: 0 | 1) => string}}} SnapshotDependencies
 */

// Load privileged worker input only from saved, authorized repositories. The
// injected profile repository is the same owner that queues durable index writes.
class ProfileDownloadSnapshot {
    #dependencies;
    /** @param {SnapshotDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }
    /** @param {string} value */
    #normalize(value) {
        return this.#dependencies.environment.platform === "win32" ? value.toLowerCase() : value;
    }
    /** @param {unknown} input @returns {SnapshotRequest} */
    validate(input) {
        if (!input || typeof input !== "object") throw Error("Unsupported profile download request");
        const request = /** @type {Record<string, unknown>} */ (input);
        const { home, url, headersString, time, headersDigest } = request;
        if (
            typeof home !== "string" ||
            !this.#dependencies.environment.homes.some(
                (allowed) => this.#normalize(allowed) === this.#normalize(this.#dependencies.paths.resolve(home))
            )
        )
            throw Error("Unsupported profile home");
        if (
            typeof url !== "string" ||
            typeof headersString !== "string" ||
            (headersDigest !== undefined &&
                (time === undefined || typeof headersDigest !== "string" || !/^[0-9a-f]{64}$/.test(headersDigest))) ||
            (time !== undefined &&
                (typeof time !== "string" || !/^[\w-]+\.ya?ml$/.test(time) || time.toLowerCase() === "list.yml"))
        )
            throw Error("Unsupported profile download request");
        let parsed;
        try {
            parsed = new URL(url);
        } catch (_invalid) {
            throw Error("Unsupported profile download request");
        }
        if (!["http:", "https:"].includes(parsed.protocol)) throw Error("Unsupported profile download request");
        return {
            home,
            url,
            headersString,
            ...(typeof headersDigest === "string" ? { headersDigest } : {}),
            language: request.language === 1 ? 1 : 0,
            ...(typeof time === "string" ? { time } : {})
        };
    }
    /** @param {string} folder @param {string} name */
    async #localFile(folder, name) {
        if (!name || name === "." || name === ".." || /[\\/:\0]/.test(name)) throw Error("Invalid profile filename");
        const file = this.#dependencies.paths.join(folder, name);
        try {
            const real = await this.#dependencies.storage.realpath(file);
            if (this.#normalize(this.#dependencies.paths.dirname(real)) !== this.#normalize(folder))
                throw Error("Profile file escapes its directory");
        } catch (error) {
            if (!error || typeof error !== "object" || !("code" in error) || error.code !== "ENOENT") throw error;
        }
        return file;
    }
    /** @param {string} home @param {SavedSettings} settings */
    async #folder(home, settings) {
        const { paths, storage } = this.#dependencies;
        const custom = settings.profilePath;
        if (custom && typeof custom !== "string") throw Error("Invalid saved profile directory");
        const configured = paths.resolve(typeof custom === "string" && custom ? custom : paths.join(home, "profiles"));
        const folder = await storage.realpath(configured);
        if (!custom && this.#normalize(folder) !== this.#normalize(configured))
            throw Error("Default profile directory escapes its home");
        return folder;
    }
    /** @param {SnapshotRequest} request @param {string} folder */
    async verifyFolder(request, folder) {
        const { storage } = this.#dependencies;
        const home = await storage.realpath(request.home);
        await this.#localFile(home, "cfw-settings.yaml");
        const settings = await storage.settings.loadAsync(home);
        return this.#normalize(await this.#folder(home, settings)) === this.#normalize(folder);
    }
    /** @param {SnapshotRequest} request @param {() => boolean} [current] @returns {Promise<WorkerProfileSnapshot>} */
    async read(request, current = () => true) {
        const { storage, paths, environment, policy } = this.#dependencies;
        const live = () => {
            if (!current()) throw Error("Profile preparation cancelled");
        };
        live();
        const home = await storage.realpath(request.home);
        live();
        await this.#localFile(home, "cfw-settings.yaml");
        const settings = await storage.settings.loadAsync(home);
        live();
        const profilesPath = await this.#folder(home, settings);
        await this.#localFile(profilesPath, "list.yml");
        const profiles = await storage.profiles.loadAsync(profilesPath);
        live();
        if (request.time) {
            const source = profiles.files.find(
                (profile) => profile.time === request.time && profile.url === request.url
            );
            const headers = source?.headers ?? "";
            if (
                !source ||
                (request.headersDigest &&
                    (typeof headers !== "string" || request.headersDigest !== (await profileSourceDigest(headers))))
            )
                throw Object.assign(Error("Profile target changed"), { code: "CFW_PROFILE_TARGET_CHANGED" });
            live();
        }
        for (const profile of profiles.files) {
            live();
            if (profile.time.toLowerCase() === "list.yml" || !/^[\w-]+\.ya?ml$/.test(profile.time))
                throw Error("Invalid saved profile filename");
        }
        // The repository validates the whole index in memory. Only the selected
        // target and its sidecars are consumed by this worker.
        if (request.time) {
            await this.#localFile(profilesPath, request.time);
            await this.#localFile(profilesPath, request.time.replace(/\.ya?ml$/, ".base.yml"));
            await this.#localFile(profilesPath, request.time.replace(/\.ya?ml$/, ".change.yml"));
        }
        live();
        const confData =
            this.#dependencies.serialization.parse(
                await storage.readText(await this.#localFile(home, "config.yaml"))
            ) || {};
        live();
        const temporary = await storage.realpath(environment.tempDirectory);
        const logPath = await this.#localFile(temporary, "cfw-parser.log");
        live();
        return {
            payload: {
                type: "download",
                url: request.url,
                headersString: request.headersString,
                ...(request.time ? { targetTime: request.time } : {}),
                app: { clashPath: home, profilesPath, profiles, settings, confData },
                language: request.language,
                logPath
            },
            workerTimeout: policy.timeout(settings, request.url),
            notifications: Boolean(settings.showNotifications),
            timeoutResult: {
                result: {
                    success: false,
                    code: "CFW_PROFILE_TIMEOUT",
                    message: policy.timeoutMessage(request.language)
                },
                mutations: []
            }
        };
    }
}

module.exports = { ProfileDownloadSnapshot };
