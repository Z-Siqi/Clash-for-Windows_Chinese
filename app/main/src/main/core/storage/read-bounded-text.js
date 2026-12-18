// @ts-check
"use strict";

class BoundedTextBuffer {
    #limit;
    #size = 0;
    /** @type {Buffer[]} */
    #chunks = [];

    /** @param {number} limit */
    constructor(limit) {
        this.#limit = limit;
    }
    get remaining() {
        return Math.min(65536, this.#limit + 1 - this.#size);
    }

    /** @param {Buffer} buffer @param {number} count */
    append(buffer, count) {
        this.#size += count;
        if (this.#size > this.#limit) throw Error("Text file grew beyond its size limit");
        this.#chunks.push(buffer.subarray(0, count));
    }

    toString() {
        return Buffer.concat(this.#chunks, this.#size).toString("utf8");
    }
}

/** @typedef {{fs: typeof import("node:fs"), maxBytes?: number}} BoundedTextDependencies */
class BoundedTextReader {
    #fs;
    #limit;

    /** @param {BoundedTextDependencies} dependencies */
    constructor({ fs, maxBytes = 33554432 }) {
        if (!Number.isSafeInteger(maxBytes) || maxBytes < 0) throw Error("Invalid text file size limit");
        this.#fs = fs;
        this.#limit = maxBytes;
    }

    get #flags() {
        return this.#fs.constants.O_RDONLY | (this.#fs.constants.O_NOFOLLOW || 0);
    }

    /** @param {{isFile(): boolean, size: number}} stat */
    #validate(stat) {
        if (!stat.isFile() || stat.size > this.#limit) throw Error("Invalid or oversized text file");
    }

    /** @param {string} file */
    async read(file) {
        const descriptor = await this.#fs.promises.open(file, this.#flags);
        try {
            this.#validate(await descriptor.stat());
            const content = new BoundedTextBuffer(this.#limit);
            while (content.remaining > 0) {
                const chunk = Buffer.alloc(content.remaining);
                const { bytesRead } = await descriptor.read(chunk, 0, chunk.length, null);
                if (!bytesRead) return content.toString();
                content.append(chunk, bytesRead);
            }
            return content.toString();
        } finally {
            await descriptor.close();
        }
    }
}

/** @param {BoundedTextDependencies & {file: string}} options */
function readBoundedTextAsync(options) {
    return new BoundedTextReader(options).read(options.file);
}

module.exports = { BoundedTextBuffer, BoundedTextReader, readBoundedTextAsync };
