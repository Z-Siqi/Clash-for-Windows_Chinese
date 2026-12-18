// @ts-check
"use strict";

const { writeAtomicAsync } = require("../../../shared/core/storage/atomic-file");
const { createNodeHttpAgents } = require("../../../shared/core/network/node-http-agents");

/** @typedef {{name: string, size: number}} TarHeader */
/** @typedef {import("node:stream").Writable & {on(event: "entry", listener: (header: TarHeader, stream: import("node:stream").Readable, next: () => void) => void): unknown}} TarArchive */
/**
 * @typedef {object} GeoipDependencies
 * @property {Pick<typeof import("node:fs"), "promises">} fs
 * @property {Pick<typeof import("node:path"), "join"|"dirname"|"basename"|"posix">} path
 * @property {Pick<import("axios").AxiosStatic, "get">} axios
 * @property {Pick<typeof import("node:zlib"), "gunzip">} zlib
 * @property {{extract: () => TarArchive}} tarStream
 * @property {typeof createNodeHttpAgents} [createAgents]
 * @property {number} [timeoutMs]
 * @property {typeof setTimeout} [scheduleTimeout]
 * @property {typeof clearTimeout} [cancelTimeout]
 */
/** @typedef {{home: string, url?: string, token?: string, onProgress?: (value: number) => void}} GeoipUpdate */

const DOWNLOAD_LIMIT = 33554432;
const marker = Buffer.from([171, 205, 239, ...Buffer.from("MaxMind.com")]);

class GeoipRuntime {
    #dependencies;
    #closed = false;
    /** @type {Map<AbortController, import("../../../shared/core/network/node-http-agents").NodeHttpAgents>} */
    #pending = new Map();

    /** @param {GeoipDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }
    /** @param {string} url @param {(value: number) => void} onProgress */
    async #download(url, onProgress) {
        if (this.#closed) throw Error("GeoIP updater is closed");
        const {
            axios,
            createAgents = createNodeHttpAgents,
            timeoutMs = 120000,
            scheduleTimeout = setTimeout,
            cancelTimeout = clearTimeout
        } = this.#dependencies;
        const agents = createAgents();
        const controller = new AbortController();
        this.#pending.set(controller, agents);
        // Axios's socket timeout alone does not bound a slowly delivered body.
        const deadline = scheduleTimeout(() => controller.abort(), timeoutMs);
        try {
            const response = await axios.get(url, {
                proxy: false,
                timeout: timeoutMs,
                signal: controller.signal,
                httpAgent: agents.httpAgent,
                httpsAgent: agents.httpsAgent,
                maxRedirects: 10,
                maxContentLength: DOWNLOAD_LIMIT,
                responseType: "arraybuffer",
                onDownloadProgress: (progress) => onProgress(Math.max(0, Math.min(1, progress.progress || 0)))
            });
            const data = /** @type {unknown} */ (response.data);
            if (!(data instanceof Uint8Array)) throw Error("Invalid GeoIP response");
            if (data.byteLength > DOWNLOAD_LIMIT) throw Error("GeoIP download is too large");
            return Buffer.isBuffer(data) ? data : Buffer.from(data);
        } catch (error) {
            if (error instanceof Error && /maxContentLength/.test(error.message))
                throw Error("GeoIP download is too large");
            throw error;
        } finally {
            cancelTimeout(deadline);
            this.#pending.delete(controller);
            // The arraybuffer response settles only after the full body drains.
            agents.dispose();
        }
    }
    /** @param {Buffer} compressed @returns {Promise<Buffer>} */
    async #extractDatabase(compressed) {
        const { zlib, tarStream, path } = this.#dependencies;
        const content = await new Promise((resolve, reject) => {
            zlib.gunzip(compressed, { maxOutputLength: 134217728 }, (error, output) =>
                error ? reject(error) : resolve(output)
            );
        });
        return new Promise((resolve, reject) => {
            const archive = tarStream.extract();
            /** @type {Buffer|undefined} */
            let database;
            let matches = 0;
            archive.on(
                "entry",
                /** @type {(header: TarHeader, entry: import("node:stream").Readable, next: () => void) => void} */ (
                    (header, entry, next) => {
                        entry.once("error", reject);
                        if (path.posix.basename(header.name) !== "GeoLite2-Country.mmdb") {
                            entry.once("end", next);
                            entry.resume();
                            return;
                        }
                        if (++matches > 1 || header.size > DOWNLOAD_LIMIT) {
                            archive.destroy(Error("Invalid GeoIP archive"));
                            entry.resume();
                            return;
                        }
                        /** @type {Buffer[]} */
                        const chunks = [];
                        let size = 0;
                        entry.on(
                            "data",
                            /** @param {Buffer} chunk */ (chunk) => {
                                size += chunk.length;
                                if (size > DOWNLOAD_LIMIT) archive.destroy(Error("GeoIP database is too large"));
                                else chunks.push(chunk);
                            }
                        );
                        entry.once("end", () => {
                            database = Buffer.concat(chunks);
                            next();
                        });
                    }
                )
            );
            archive.once("error", reject);
            archive.once("finish", () => (database ? resolve(database) : reject(Error("GeoIP database is absent"))));
            archive.end(content);
        });
    }
    /** @param {GeoipUpdate} request */
    async update({
        home,
        url = "",
        token = "",
        onProgress = () => {
            /* Progress reporting is optional. */
        }
    }) {
        const { fs, path } = this.#dependencies;
        if (typeof token !== "string" || token.length > 4096 || typeof url !== "string")
            throw Error("Invalid GeoIP download request");
        const targetUrl = token
            ? `https://download.maxmind.com/app/geoip_download?edition_id=GeoLite2-Country&license_key=${encodeURIComponent(token)}&suffix=tar.gz`
            : url;
        if (!["http:", "https:"].includes(new URL(targetUrl).protocol)) throw Error("Unsupported GeoIP URL");
        const body = await this.#download(targetUrl, onProgress);
        const database = token ? await this.#extractDatabase(body) : body;
        if (this.#closed) throw Error("GeoIP updater is closed");
        if (database.length < 128 || !database.subarray(Math.max(0, database.length - 131072)).includes(marker))
            throw Error("GeoIP metadata signature is absent");
        await writeAtomicAsync({ fs, path, file: path.join(home, "Country.mmdb"), content: database });
        onProgress(1);
        return (await fs.promises.stat(path.join(home, "Country.mmdb"))).mtimeMs;
    }
    dispose() {
        if (this.#closed) return;
        this.#closed = true;
        for (const [controller, agents] of this.#pending) {
            controller.abort();
            agents.dispose();
        }
        this.#pending.clear();
    }
}

/** @param {GeoipDependencies} dependencies */
function createGeoipRuntime(dependencies) {
    return new GeoipRuntime(dependencies);
}

module.exports = { GeoipRuntime, createGeoipRuntime };
