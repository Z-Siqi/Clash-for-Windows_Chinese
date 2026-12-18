"use strict";

const fs = require("node:fs");

// Truncation alone does not reset the offset after a read or earlier snapshot.
function replaceContents(fd, text) {
    const bytes = Buffer.from(text);
    let offset = 0;
    while (offset < bytes.length) {
        const written = fs.writeSync(fd, bytes, offset, bytes.length - offset, offset);
        if (!written) throw Error("Incomplete file write");
        offset += written;
    }
    fs.ftruncateSync(fd, bytes.length);
}

module.exports = { replaceContents };
