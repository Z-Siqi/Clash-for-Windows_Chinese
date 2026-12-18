// @ts-check
"use strict";

/** @typedef {{fs: Pick<typeof import("node:fs"),"promises">, path: Pick<typeof import("node:path"),"dirname"|"join"|"basename">}} FileDependencies */
/** @typedef {FileDependencies & {file: string, content: string | Uint8Array}} AtomicWrite */

/** @typedef {Pick<import("node:fs").BigIntStats,"dev"|"ino">} FileIdentity */
/** @param {FileDependencies["fs"]} fs @param {string} file @param {FileIdentity} identity */
async function matchesFileIdentity(fs, file, identity) {
    try {
        const current = await fs.promises.lstat(file, { bigint: true });
        return (
            current.isFile() &&
            !current.isSymbolicLink() &&
            // Windows Node 22 may report dev=0 for path stat and a volume
            // number for handle stat. The exact file ID remains comparable.
            (current.dev === identity.dev ||
                (process.platform === "win32" && (current.dev === 0n || identity.dev === 0n))) &&
            current.ino === identity.ino
        );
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
    /** @param {Pick<AtomicWrite,"file"|"content">} options */
    async writeAsync({ file, content }) {
        const temporary = this.temporary(file);
        let descriptor;
        let owned = false;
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
            if (!(await matchesFileIdentity(this.fs, temporary, identity)))
                throw Object.assign(new Error("Atomic temporary file was replaced"), {
                    code: "CFW_ATOMIC_TEMP_CHANGED"
                });
            await this.fs.promises.rename(temporary, file);
            owned = false;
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
                    if (await matchesFileIdentity(this.fs, temporary, identity))
                        await this.fs.promises.unlink(temporary);
                } catch (error) {
                    failure ||= { error };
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
