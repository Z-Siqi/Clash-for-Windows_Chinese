// @ts-check
"use strict";

/** Owns the fixed, shared installation location outside writable data homes. */
class WindowsServicePaths {
    /** @param {Pick<typeof import('node:path'),'join'>} path @param {string} [programFiles] */
    constructor(path, programFiles = "C:\\Program Files") {
        this.path = path;
        this.programFiles = programFiles;
    }
    directory() {
        return this.path.join(this.programFiles, "Clash for Windows Service");
    }
}
/** @param {Pick<typeof import('node:path'),'join'>} path @param {string} [programFiles] */
function windowsServiceDirectory(path, programFiles) {
    return new WindowsServicePaths(path, programFiles).directory();
}
module.exports = { windowsServiceDirectory, WindowsServicePaths };
