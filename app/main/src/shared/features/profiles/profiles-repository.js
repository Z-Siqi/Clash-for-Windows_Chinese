// @ts-check
"use strict";

const { parseProfileYaml } = require("../../core/clash-core/profile-yaml");

const { writeAtomicAsync, matchesFileIdentity } = require("../../core/storage/atomic-file");
const { profileSourceDigest } = require("../../core/storage/profile-source-digest");
const LOCAL_PROFILE = /^[\w-]+\.ya?ml$/i;
const MAX_PROFILE_BYTES = 32 * 1024 * 1024;

/** @typedef {import("../../core/ipc/contracts").ProfileEntry} ProfileEntry */
/** @typedef {{index:number,entry?:ProfileEntry,sourceDigest?:string,downloadTime?:string}} PreviousSelection */
/** @typedef {import("../../core/ipc/contracts").ProfileRecovery} ProfileRecovery */
/** @typedef {import("../../core/ipc/contracts").ProfileList} ProfileList */
/** @typedef {{parse: (source: string, options?: object) => unknown, stringify: (value: unknown) => string}} ProfileYaml */

class ProfilesRepositoryError extends Error {
    /** @param {string} code @param {string} category */
    constructor(code, category) {
        super("Profiles repository operation failed");
        this.code = code;
        this.category = category;
    }
}

function invalidList() {
    return new ProfilesRepositoryError("CFW_PROFILES_INVALID", "invalid");
}

class ProfilesRepository {
    /** @param {unknown} value @returns {ProfileList} */
    static validate(value) {
        if (!value || typeof value !== "object" || Array.isArray(value)) throw invalidList();
        const profiles = /** @type {Record<string,unknown>} */ (value);
        if (
            !Array.isArray(profiles.files) ||
            typeof profiles.index !== "number" ||
            !Number.isInteger(profiles.index) ||
            profiles.index < -1 ||
            profiles.index >= profiles.files.length
        )
            throw invalidList();
        const seen = new Set();
        for (const profile of profiles.files) {
            if (
                !profile ||
                typeof profile !== "object" ||
                Array.isArray(profile) ||
                typeof profile.time !== "string" ||
                !LOCAL_PROFILE.test(profile.time) ||
                profile.time.toLowerCase() === "list.yml" ||
                seen.has(profile.time.toLowerCase())
            )
                throw invalidList();
            seen.add(profile.time.toLowerCase());
        }
        return /** @type {ProfileList} */ (profiles);
    }
    /** @param {{fs: typeof import("node:fs"), path: typeof import("node:path"), yaml: ProfileYaml, now?: () => number}} dependencies */
    constructor({ fs, path, yaml, now = Date.now }) {
        this.fs = fs;
        this.path = path;
        this.yaml = yaml;
        this.now = now;
        /** @type {Map<string,Promise<ProfileList>>} */
        this.pending = new Map();
        /** @type {Set<string>} */
        this.cleaning = new Set();
        /** @type {Map<string,Promise<unknown>>} */
        this.operations = new Map();
        /** @type {Map<string,number>} */
        this.revisions = new Map();
    }
    /** @param {string} folder @param {string} [name] */
    file(folder, name = "list.yml") {
        if (!folder) throw new ProfilesRepositoryError("CFW_PROFILES_DIRECTORY", "directory");
        return this.path.join(folder, name);
    }
    /** @param {string} source @returns {ProfileList} */
    parse(source) {
        try {
            return validateProfiles(this.yaml.parse(source, { merge: true, schema: "yaml-1.1" }));
        } catch (_error) {
            throw invalidList();
        }
    }
    /** @param {unknown} error @param {string} stage */
    ioError(error, stage) {
        if (error instanceof ProfilesRepositoryError) return error;
        const code = error && typeof error === "object" && "code" in error ? String(error.code) : "";
        const category = ["EACCES", "EPERM", "EROFS"].includes(code)
            ? "permission"
            : code === "ENOENT"
              ? "missing"
              : "io";
        return new ProfilesRepositoryError(`CFW_PROFILES_${stage}_${category.toUpperCase()}`, category);
    }
    /** @param {string} folder @param {string} [name] */
    async read(folder, name = "list.yml") {
        const file = this.file(folder, name);
        try {
            const stat = await this.fs.promises.lstat(file);
            if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_PROFILE_BYTES)
                throw new ProfilesRepositoryError("CFW_PROFILES_READ_UNSAFE", "unsafe");
            return await this.fs.promises.readFile(file, "utf8");
        } catch (error) {
            throw this.ioError(error, "READ");
        }
    }
    /** @param {string} folder @returns {Promise<ProfileList>} */
    async #loadSnapshot(folder) {
        return this.parse(await this.read(folder));
    }
    /** @param {string} folder */
    loadAsync(folder) {
        // Windows may retain the old index entry until a reader closes. Own
        // snapshot reads in the same queue as replacement so rename never races
        // an internal reader. Nested write transactions use the private snapshot.
        return this.exclusive(folder, () => this.#loadSnapshot(folder));
    }
    /** @param {string} folder @param {string} name */
    async assertLocalTargetAsync(folder, name) {
        const file = this.file(folder, name);
        try {
            const stat = await this.fs.promises.lstat(file);
            if (!stat.isFile() || stat.isSymbolicLink()) throw invalidList();
        } catch (error) {
            if (!(error && typeof error === "object" && "code" in error && error.code === "ENOENT")) throw error;
        }
        return file;
    }
    /** @param {string} folder @param {ProfileList} profiles @param {{list:string,profile:string,time:string}} [expectedSource] */
    async persist(folder, profiles, expectedSource) {
        validateProfiles(profiles);
        try {
            await this.assertLocalTargetAsync(folder, "list.yml");
            await writeAtomicAsync({
                fs: this.fs,
                path: this.path,
                file: this.file(folder),
                content: this.yaml.stringify(profiles),
                // Also catch edits made while writing the recovery copy or
                // flushing the replacement. An external writer is not locked.
                verifyTarget:
                    expectedSource === undefined
                        ? undefined
                        : async () => {
                              if (
                                  (await this.read(folder)) !== expectedSource.list ||
                                  (await this.read(folder, expectedSource.time)) !== expectedSource.profile
                              )
                                  throw invalidList();
                          }
            });
        } catch (error) {
            throw this.ioError(error, "WRITE");
        }
    }
    /** @template T @param {string} folder @param {()=>Promise<T>} action @returns {Promise<T>} */
    exclusive(folder, action) {
        const predecessor = this.operations.get(folder) || Promise.resolve();
        const task = predecessor
            .catch(() => {
                /* A failed predecessor does not poison later writes. */
            })
            .then(action);
        this.operations.set(folder, task);
        const release = () => {
            if (this.operations.get(folder) === task) this.operations.delete(folder);
        };
        return task.then(
            (value) => {
                release();
                return value;
            },
            (error) => {
                release();
                throw error;
            }
        );
    }
    /** @param {string} folder */
    changed(folder) {
        this.revisions.set(folder, (this.revisions.get(folder) || 0) + 1);
    }
    /** @param {string} folder @param {ProfileList} profiles @param {PreviousSelection} [previous] */
    async saveAsync(folder, profiles, previous) {
        validateProfiles(profiles);
        // Selection writes change only the index. A preference additionally
        // changes one record, so compare against that record's former value.
        /** @type {ProfileList|undefined} */
        let expected;
        if (previous !== undefined) {
            if (!previous || !Number.isInteger(previous.index)) throw invalidList();
            const files = profiles.files.slice();
            // Subscription usage and homepage belong to the file that was
            // downloaded. It need not be the selected startup profile.
            let index = previous.index;
            if (previous.downloadTime !== undefined) {
                if (previous.index !== profiles.index || !previous.sourceDigest) throw invalidList();
                index = files.findIndex((file) => file.time === previous.downloadTime);
                if (index < 0) throw invalidList();
                if (previous.entry === undefined) {
                    if (index !== files.length - 1) throw invalidList();
                    files.pop();
                }
            }
            if (previous.entry !== undefined) {
                if (!previous.entry || previous.entry.time !== files[index]?.time) throw invalidList();
                files[index] = previous.entry;
            }
            expected = validateProfiles({ ...profiles, index: previous.index, files });
        }
        this.changed(folder);
        return this.exclusive(folder, async () => {
            try {
                await this.saveSnapshot(folder, profiles, expected, previous?.sourceDigest, previous?.downloadTime);
            } catch (error) {
                throw this.ioError(error, "WRITE");
            }
        });
    }
    /** @param {string} folder @param {ProfileList} profiles @param {ProfileList} [expected] @param {string} [sourceDigest] @param {string} [downloadTime] */
    async saveSnapshot(folder, profiles, expected, sourceDigest, downloadTime) {
        let previous;
        try {
            previous = await this.read(folder);
            const baseline = this.parse(previous);
            if (expected !== undefined && JSON.stringify(baseline) !== JSON.stringify(expected)) throw invalidList();
        } catch (error) {
            if (
                expected !== undefined ||
                !(error instanceof ProfilesRepositoryError && error.code === "CFW_PROFILES_READ_MISSING")
            )
                throw error;
        }
        const time = downloadTime ?? profiles.files[profiles.index]?.time;
        if (expected && !time) throw invalidList();
        const expectedSource =
            expected && previous !== undefined
                ? { list: previous, time, profile: await this.read(folder, time) }
                : undefined;
        if (
            sourceDigest !== undefined &&
            (!expectedSource ||
                typeof sourceDigest !== "string" ||
                !/^[0-9a-f]{64}$/.test(sourceDigest) ||
                sourceDigest !== (await profileSourceDigest(expectedSource.profile)))
        )
            throw invalidList();
        await writeAtomicAsync({
            fs: this.fs,
            path: this.path,
            file: await this.assertLocalTargetAsync(folder, ".list.yml.valid"),
            content: previous || this.yaml.stringify(profiles)
        });
        await this.persist(folder, profiles, expectedSource);
    }
    /** @param {string} folder @param {string} time */
    async removeAsync(folder, time) {
        this.changed(folder);
        return this.exclusive(folder, async () => {
            try {
                const current = await this.#loadSnapshot(folder);
                const index = current.files.findIndex((profile) => profile.time === time);
                if (index < 0) throw new ProfilesRepositoryError("CFW_PROFILES_UNKNOWN", "invalid");
                const files = current.files.filter((profile) => profile.time !== time);
                const next = {
                    ...current,
                    files,
                    index: current.index === index ? -1 : current.index > index ? current.index - 1 : current.index
                };
                // Keep user bytes until the index has durably recorded the removal.
                await this.saveSnapshot(folder, next);
                for (const name of [
                    time,
                    time.replace(/\.ya?ml$/i, ".base.yml"),
                    time.replace(/\.ya?ml$/i, ".change.yml")
                ]) {
                    try {
                        await this.fs.promises.unlink(await this.assertLocalTargetAsync(folder, name));
                    } catch (_error) {
                        /* A retained orphan is safer than undoing a committed index. */
                    }
                }
                return next;
            } catch (error) {
                throw this.ioError(error, "WRITE");
            }
        });
    }
    /** @param {string} folder @param {()=>string|Promise<string>} [readDefaultProfile] @returns {Promise<ProfileList>} */
    initialize(folder, readDefaultProfile) {
        const pending = this.pending.get(folder);
        if (pending) return pending;
        this.changed(folder);
        const task = this.exclusive(folder, () => this.initializeOnce(folder, readDefaultProfile)).finally(() =>
            this.pending.delete(folder)
        );
        this.pending.set(folder, task);
        return task;
    }
    /** @param {string} folder */
    async scanLocal(folder) {
        const files = [];
        let hasCandidates = false;
        for (const name of (await this.fs.promises.readdir(folder)).sort()) {
            if (!LOCAL_PROFILE.test(name) || name.toLowerCase() === "list.yml") continue;
            hasCandidates = true;
            try {
                const parsed = parseProfileYaml(this.yaml, await this.read(folder, name), { schema: "yaml-1.1" });
                if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) continue;
                files.push({ time: name, name, url: "", selected: [] });
            } catch (_error) {
                /* Preserve unvalidated/unreadable files, never select or remove them. */
            }
        }
        return { files, hasCandidates };
    }
    /** @param {string} folder @param {()=>string|Promise<string>} [readDefaultProfile] @returns {Promise<ProfileList>} */
    async initializeOnce(folder, readDefaultProfile) {
        try {
            await this.fs.promises.mkdir(folder, { recursive: true });
        } catch (error) {
            throw this.ioError(error, "WRITE");
        }
        /** @type {ProfileList | undefined} */
        let list;
        let source, reason;
        try {
            source = await this.read(folder);
            list = this.parse(source);
        } catch (error) {
            if (error instanceof ProfilesRepositoryError && error.code === "CFW_PROFILES_READ_MISSING")
                reason = "missing";
            else if (error instanceof ProfilesRepositoryError && error.code === "CFW_PROFILES_INVALID")
                reason = "corrupt";
            else throw error; // Unreadable is not corrupt: never overwrite permission failures.
        }
        if (reason) {
            let backup;
            try {
                backup = this.parse(await this.read(folder, ".list.yml.valid"));
            } catch (error) {
                if (
                    !(error instanceof ProfilesRepositoryError) ||
                    !["CFW_PROFILES_INVALID", "CFW_PROFILES_READ_MISSING"].includes(error.code)
                )
                    throw error;
            }
            const scanned = backup ? undefined : await this.scanLocal(folder);
            let quarantine;
            if (reason === "corrupt") {
                // Preserve exact evidence with exclusive creation before replacing anything.
                // A failed quarantine/write leaves the original index and all profiles intact.
                quarantine = `list.corrupt-${this.now()}-${Math.random().toString(16).slice(2)}.yml`;
                try {
                    const bytes = await this.fs.promises.readFile(this.file(folder));
                    if (bytes.toString("utf8") !== source)
                        throw new ProfilesRepositoryError("CFW_PROFILES_CHANGED", "changed");
                    const handle = await this.fs.promises.open(this.file(folder, quarantine), "wx", 0o600);
                    try {
                        await handle.writeFile(bytes);
                        await handle.sync();
                    } finally {
                        await handle.close();
                    }
                    if (!(await this.fs.promises.readFile(this.file(folder))).equals(bytes))
                        throw new ProfilesRepositoryError("CFW_PROFILES_CHANGED", "changed");
                } catch (error) {
                    throw this.ioError(error, "WRITE");
                }
            }
            list = backup ? { ...backup } : { files: scanned?.files || [], index: -1 };
            if (reason === "corrupt" || backup || scanned?.hasCandidates) {
                list.recovery = {
                    reason,
                    source: backup ? "backup" : "local",
                    requiresReview: true,
                    ...(quarantine ? { quarantine } : {})
                };
            }
            await this.persist(folder, list);
        } else if (list && !list.recovery && source !== undefined) {
            // Establish a validated fallback for old installations before their
            // first edit; no index bytes or subscription metadata are rewritten.
            try {
                await writeAtomicAsync({
                    fs: this.fs,
                    path: this.path,
                    file: await this.assertLocalTargetAsync(folder, ".list.yml.valid"),
                    content: source
                });
            } catch (error) {
                throw this.ioError(error, "WRITE");
            }
        }
        if (!list) throw invalidList();
        // Recovered data never guesses a subscription or activity. Only a genuinely
        // empty healthy installation may copy the base configuration as its default.
        if (list.recovery || list.files.length || !readDefaultProfile) return list;
        const defaultSource = await readDefaultProfile();
        let parsed;
        try {
            parsed = this.yaml.parse(defaultSource);
        } catch (_error) {
            throw invalidList();
        }
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw invalidList();
        let timestamp = this.now(),
            time;
        /** @type {import("../../core/storage/atomic-file").FileIdentity|undefined} */
        let identity;
        for (;;) {
            time = `${timestamp++}.yml`;
            try {
                const handle = await this.fs.promises.open(this.file(folder, time), "wx", 0o600);
                try {
                    identity = await handle.stat({ bigint: true });
                    await handle.writeFile(defaultSource, "utf8");
                    await handle.sync();
                } finally {
                    await handle.close();
                }
                break;
            } catch (error) {
                if (!(error && typeof error === "object" && "code" in error && error.code === "EEXIST"))
                    throw this.ioError(error, "WRITE");
            }
        }
        const next = { ...list, files: [{ name: "config.yaml", url: "", time, selected: [] }], index: 0 };
        try {
            await writeAtomicAsync({
                fs: this.fs,
                path: this.path,
                file: await this.assertLocalTargetAsync(folder, ".list.yml.valid"),
                content: this.yaml.stringify(list)
            });
        } catch (error) {
            if (identity && (await matchesFileIdentity(this.fs, this.file(folder, time), identity)))
                await this.fs.promises.unlink(this.file(folder, time));
            throw error;
        }
        // A rename may have succeeded before a directory flush failed. Keep
        // the profile once index replacement has been attempted.
        try {
            await this.persist(folder, next);
        } catch (error) {
            // Only remove the new file when the live index proves it was
            // never referenced. A post-rename flush failure can commit it.
            try {
                const live = await this.#loadSnapshot(folder);
                if (
                    !live.files.some((profile) => profile.time === time) &&
                    identity &&
                    (await matchesFileIdentity(this.fs, this.file(folder, time), identity))
                )
                    await this.fs.promises.unlink(this.file(folder, time));
            } catch (_cleanupError) {
                /* Keep the profile when the live index cannot be verified. */
            }
            throw error;
        }
        return next;
    }
    /** @param {ProfileList} profiles */
    canCleanup(profiles) {
        return !profiles.recovery?.requiresReview;
    }
    /** @param {string} folder */
    async #cleanupIndexes(folder) {
        return Promise.all(
            ["list.yml", ".list.yml.valid"].map(async (name) => {
                try {
                    const stat = await this.fs.promises.lstat(this.file(folder, name), { bigint: true });
                    if (!stat.isFile() || stat.isSymbolicLink() || !stat.ino) return null;
                    return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
                } catch (error) {
                    if (name !== "list.yml" && error instanceof Error && "code" in error && error.code === "ENOENT")
                        return "absent";
                    return null;
                }
            })
        );
    }
    /** @param {string} folder @param {(profiles:ProfileList,canDelete:()=>boolean,unchanged:()=>Promise<boolean>)=>Promise<number>} removeOrphans */
    async cleanup(folder, removeOrphans) {
        if (this.pending.has(folder) || this.cleaning.has(folder)) return 0;
        this.cleaning.add(folder);
        const revision = this.revisions.get(folder) || 0;
        return this.exclusive(folder, async () => {
            try {
                // Other programs do not advance our in-memory revision. Cover
                // both indexes through the potentially slow content check.
                const before = await this.#cleanupIndexes(folder);
                if (before.includes(null)) return 0;
                const unchanged = async () =>
                    (await this.#cleanupIndexes(folder)).every((value, index) => value === before[index]);
                const profiles = await this.#loadSnapshot(folder);
                const canDelete = () => revision === (this.revisions.get(folder) || 0);
                if (!this.canCleanup(profiles) || !canDelete()) return 0;
                // An unpublished download can still be referenced by the recovery index.
                let backup;
                try {
                    backup = this.parse(await this.read(folder, ".list.yml.valid"));
                } catch (error) {
                    if (!(error instanceof ProfilesRepositoryError) || error.code !== "CFW_PROFILES_READ_MISSING")
                        return 0;
                }
                const protectedFiles = backup ? [...profiles.files, ...backup.files] : profiles.files;
                return canDelete()
                    ? await removeOrphans({ ...profiles, files: protectedFiles }, canDelete, unchanged)
                    : 0;
            } finally {
                this.cleaning.delete(folder);
            }
        });
    }
}

const validateProfiles = ProfilesRepository.validate;

/** @param {ConstructorParameters<typeof ProfilesRepository>[0]} dependencies */
function createProfilesRepository(dependencies) {
    return new ProfilesRepository(dependencies);
}
module.exports = { ProfilesRepository, ProfilesRepositoryError, createProfilesRepository, validateProfiles };
