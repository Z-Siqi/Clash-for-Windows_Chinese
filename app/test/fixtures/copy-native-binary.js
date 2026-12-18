"use strict";

const fs = require("node:fs");
const path = require("node:path");

function copyNativeBinary(source, directory) {
    const binary = path.join(directory, path.basename(source));
    fs.copyFileSync(source, binary);
    // Git stores several packaged POSIX cores without executable mode.
    // Adjust only a temporary copy, never a developer's packaged assets.
    if (process.platform !== "win32") fs.chmodSync(binary, 0o755);
    return binary;
}

module.exports = { copyNativeBinary };
