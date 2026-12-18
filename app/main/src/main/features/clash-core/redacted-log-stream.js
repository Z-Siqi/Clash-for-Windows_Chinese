// @ts-check
"use strict";

const { Transform } = require("node:stream");
const { StringDecoder } = require("node:string_decoder");

/** Redacts a fixed set of credentials across arbitrary UTF-8 chunk boundaries.
 * Each output source needs its own transform.
 * @param {unknown[]} values */
function createRedactedLogStream(values) {
    const strings = /** @type {string[]} */ (values.filter((value) => typeof value === "string" && value.length > 0));
    const secrets = [...new Set(strings)].sort((left, right) => right.length - left.length);
    const overlap = Math.max(0, ...secrets.map((value) => value.length - 1));
    const decoder = new StringDecoder("utf8");
    let pending = "";
    /** @param {string} text @param {boolean} final */
    function consume(text, final) {
        pending += text;
        const limit = final ? pending.length : Math.max(0, pending.length - overlap);
        let index = 0;
        let output = "";
        while (index < limit) {
            const secret = secrets.find((value) => pending.startsWith(value, index));
            if (secret) {
                output += "<redacted>";
                index += secret.length;
            } else output += pending[index++];
        }
        pending = pending.slice(index);
        // Do not encode half of a surrogate pair into a separate chunk.
        if (!final && /[\uD800-\uDBFF]$/.test(output)) {
            pending = output.slice(-1) + pending;
            output = output.slice(0, -1);
        }
        return output;
    }
    return new Transform({
        transform(chunk, _encoding, callback) {
            callback(null, consume(decoder.write(chunk), false));
        },
        flush(callback) {
            callback(null, consume(decoder.end(), true));
        }
    });
}

module.exports = { createRedactedLogStream };
