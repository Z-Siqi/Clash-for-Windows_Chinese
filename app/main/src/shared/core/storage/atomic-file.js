// @ts-check
"use strict";

/** @typedef {{fs: Pick<typeof import("node:fs"),"promises">, path: Pick<typeof import("node:path"),"dirname"|"join"|"basename">}} FileDependencies */
/** @typedef {FileDependencies & {file: string, content: string | Uint8Array, verifyTarget?: () => Promise<void>,onPublishing?:(stat:import("node:fs").BigIntStats)=>void,onPublishRefused?:()=>void,createOnly?:boolean,onLinkedCleanupFailure?:()=>void}} AtomicWrite */

/** @typedef {Pick<import("node:fs").BigIntStats,"dev"|"ino">} FileIdentity */
/** @param {FileDependencies["fs"]} fs @param {string} file @param {FileIdentity} identity @param {AtomicWrite["onPublishing"]} [onMatch] */
async function matchesFileIdentity(fs, file, identity, onMatch) {
    try {
        const current = await fs.promises.lstat(file, { bigint: true });
        const matches =
            current.isFile() &&
            !current.isSymbolicLink() &&
            // Windows Node 22 may report dev=0 for path stat and a volume
            // number for handle stat. The exact file ID remains comparable.
            (current.dev === identity.dev ||
                (process.platform === "win32" && (current.dev === 0n || identity.dev === 0n))) &&
            current.ino === identity.ino;
        if (matches) onMatch?.(current);
        return matches;
    } catch (error) {
        if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return false;
        throw error;
    }
}

class AtomicFile {
    static #sequence = 0;
    /** @param {FileDependencies} dependencies */
    constructor({ fs, path }) {
        this.fs = fs;
        this.path = path;
    }
    /** @param {string} file */
    temporary(file) {
        return this.path.join(
            this.path.dirname(file),
            `.${this.path.basename(file)}.${process.pid}.${++AtomicFile.#sequence}.tmp`
        );
    }
    /** @param {Omit<AtomicWrite,keyof FileDependencies>} options */
    async writeAsync({
        file,
        content,
        verifyTarget,
        onPublishing,
        onPublishRefused,
        createOnly,
        onLinkedCleanupFailure
    }) {
        const temporary = this.temporary(file);
        let descriptor;
        let owned = false;
        let publishing = false;
        /** @type {FileIdentity|undefined} */
        let identity;
        /** @type {{error:unknown}|undefined} */
        let failure;
        try {
            descriptor = await this.fs.promises.open(temporary, "wx", 0o600);
            owned = true;
            identity = await descriptor.stat({ bigint: true });
            await descriptor.writeFile(content, { encoding: "utf8" });
            await descriptor.sync();
            await descriptor.close();
            descriptor = undefined;
            if (verifyTarget) await verifyTarget();
            // Native watchers can fire before rename resolves. Record only the
            // checked, closed temporary file, never a later occupant of the path.
            if (!(await matchesFileIdentity(this.fs, temporary, identity, onPublishing)))
                throw Object.assign(new Error("Atomic temporary file was replaced"), {
                    code: "CFW_ATOMIC_TEMP_CHANGED"
                });
            publishing = true;
            if (createOnly) {
                // Publish complete bytes without replacing a concurrent creator.
                // The temporary name still belongs to us and is removed below.
                await this.fs.promises.link(temporary, file);
            } else {
                await this.fs.promises.rename(temporary, file);
                owned = false;
            }
            publishing = false;
            // POSIX needs the directory entry flushed too. Windows cannot open a
            // directory for fsync; the flushed file and atomic rename are retained.
            if (process.platform !== "win32") {
                const directory = await this.fs.promises.open(this.path.dirname(file), "r");
                let directoryFailure;
                try {
                    await directory.sync();
                } catch (error) {
                    directoryFailure = { error };
                }
                try {
                    await directory.close();
                } catch (error) {
                    directoryFailure ||= { error };
                }
                if (directoryFailure) throw directoryFailure.error;
            }
        } catch (error) {
            failure = { error };
        } finally {
            // A failed close must never prevent an attempt to remove our own temporary.
            try {
                await descriptor?.close();
            } catch (error) {
                failure ||= { error };
            }
            if (owned && identity) {
                try {
                    // An explicit refusal is different from an uncertain reply or a
                    // later flush failure. Only our original, unlinked temp qualifies.
                    let refused = false;
                    const error = failure?.error;
                    if (
                        await matchesFileIdentity(this.fs, temporary, identity, (stat) => {
                            refused =
                                publishing &&
                                stat.nlink === 1n &&
                                error instanceof Error &&
                                "code" in error &&
                                (error.code === "EACCES" || error.code === "EPERM" || error.code === "EBUSY");
                        })
                    ) {
                        await this.fs.promises.unlink(temporary);
                        if (refused) onPublishRefused?.();
                    }
                } catch (error) {
                    // A successful link and directory flush already published the
                    // file. Never retry removal of a name another owner may reuse.
                    if (createOnly && !failure && onLinkedCleanupFailure) onLinkedCleanupFailure();
                    else failure ||= { error };
                }
            }
        }
        if (failure) throw failure.error;
    }
}
/** @param {AtomicWrite} options */
function writeAtomicAsync(options) {
    return new AtomicFile(options).writeAsync(options);
}
module.exports = { AtomicFile, writeAtomicAsync, matchesFileIdentity };
