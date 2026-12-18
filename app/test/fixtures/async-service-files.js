"use strict";

function asyncServiceFiles(fs) {
    // Some fixtures provide an in-memory filesystem with readFileSync only.
    // Match lstat and descriptor metadata, including bigint identity fields.
    function fixtureStat(file, options = {}) {
        const bytes = Buffer.from(fs.readFileSync(file));
        const identity = require("node:crypto").createHash("sha256").update(String(file)).digest().readBigUInt64BE();
        const bigint = options.bigint === true;
        return {
            isFile: () => true,
            isDirectory: () => false,
            isSymbolicLink: () => false,
            dev: bigint ? 1n : 1,
            ino: bigint ? identity : Number(identity),
            size: bigint ? BigInt(bytes.length) : bytes.length,
            mtimeNs: bigint ? 1000000n : undefined,
            mtimeMs: 1
        };
    }
    const lstat = fs.lstatSync || fixtureStat;
    return {
        ...fs,
        lstatSync: lstat,
        realpath: (file, callback) => Promise.resolve().then(() => callback(null, fs.realpathSync(file)), callback),
        promises: {
            open: async (file, flags) => {
                let position = 0;
                return {
                    writeFile: async (content, options) => fs.writeFileSync(file, content, options),
                    stat: async (options) => fixtureStat(file, options),
                    read: async (buffer, offset, length) => {
                        const data = Buffer.from(fs.readFileSync(file));
                        const bytesRead = Math.min(length, data.length - position);
                        data.copy(buffer, offset, position, position + bytesRead);
                        position += bytesRead;
                        return { buffer, bytesRead };
                    },
                    sync: async () => {},
                    close: async () => {}
                };
            },
            rename: async (from, to) => fs.renameSync(from, to),
            access: async (file) => {
                if (!fs.existsSync(file)) {
                    const error = new Error("fixture missing");
                    error.code = "ENOENT";
                    throw error;
                }
            },
            readFile: async (...args) => fs.readFileSync(...args),
            lstat: async (...args) => lstat(...args),
            realpath: async (...args) => fs.realpathSync(...args),
            unlink: async (...args) => fs.unlinkSync(...args)
        }
    };
}

module.exports = { asyncServiceFiles };
