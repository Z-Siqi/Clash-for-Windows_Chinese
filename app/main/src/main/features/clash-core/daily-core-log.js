// @ts-check
"use strict";

const { Writable } = require("node:stream");
const { finished } = require("node:stream/promises");

/** @param {Date} now */
function createLogName(now) {
    /** @param {number} value */
    const pad = (value) => String(value).padStart(2, "0");
    return (
        `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-` +
        `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}.log`
    );
}

// Rotate downstream of both redaction filters. The shared writable serializes
// stdout/stderr and keeps their decoder state intact across local midnight.
/** @param {{now:()=>Date,open:(name:string)=>Promise<Writable>}} options */
async function createDailyCoreLog({ now, open }) {
    let date = now();
    let file = await open(createLogName(date));
    const fail = (/** @type {Error} */ error) => stream.destroy(error);
    async function close() {
        const closed = finished(file, { readable: false });
        file.end();
        await closed;
    }
    /** @param {Buffer} chunk */
    async function append(chunk) {
        const current = now();
        if (current.toDateString() !== date.toDateString()) {
            await close();
            if (stream.destroyed) return;
            file = await open(createLogName(current));
            file.on("error", fail);
            if (stream.destroyed) {
                file.destroy();
                return;
            }
            date = current;
        }
        await new Promise((resolve, reject) =>
            file.write(chunk, (error) => (error ? reject(error) : resolve(undefined)))
        );
    }
    const stream = new Writable({
        write(chunk, _encoding, done) {
            append(chunk).then(() => done(), done);
        },
        final(done) {
            close().then(() => done(), done);
        },
        destroy(error, done) {
            file.destroy();
            done(error);
        }
    });
    file.on("error", fail);
    return stream;
}

module.exports = { createDailyCoreLog };
