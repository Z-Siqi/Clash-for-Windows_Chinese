// @ts-check
"use strict";
/** @typedef {{cores:{name:string}[],helpers?:{name:string}[]}} InstallManifest */
/**
 * @typedef {object} PosixInstallRequest
 * @property {string} source
 * @property {string} destination
 * @property {string} credentialFile
 * @property {InstallManifest} manifest
 * @property {string} serviceFile
 * @property {string} serviceContent
 */

/** Owns the root-protected helper layout and quoted installation grammar. */
class PosixServiceInstallPolicy {
    /** @param {NodeJS.Platform} platform @param {Pick<typeof import('node:path'),'join'>} path */
    constructor(platform, path) {
        this.platform = platform;
        this.path = path;
    }
    directory() {
        return this.platform === "darwin"
            ? "/Library/PrivilegedHelperTools/com.lbyczf.cfw"
            : "/usr/lib/clash-for-windows-service";
    }
    /** @param {string} value */
    #quote(value) {
        return `'${value.replace(/'/g, `'"'"'`)}'`;
    }
    /** @param {PosixInstallRequest} request */
    build({ source, destination, credentialFile, manifest, serviceFile, serviceContent }) {
        const group = this.platform === "darwin" ? "wheel" : "root",
            path = this.path;
        const entries = [...manifest.cores, ...(manifest.helpers || [])];
        if (
            !entries.length ||
            entries.some((entry) => !/^[\w.-]+$/.test(entry.name) || entry.name === "." || entry.name === "..")
        )
            throw Error("Invalid service manifest");
        const quote = this.#quote.bind(this);
        const copies = entries.map(
            (entry) =>
                `install -o root -g ${group} -m 755 ${quote(path.join(source, "..", entry.name))} ${quote(path.join(destination, "cores", entry.name))}`
        );
        return [
            "set -eu",
            // Reject redirected destinations; helper, manifest and cores retain protected ancestors.
            `test ! -L ${quote(destination)}`,
            `test ! -L ${quote(path.join(destination, "cores"))}`,
            `install -d -o root -g ${group} -m 755 ${quote(destination)} ${quote(path.join(destination, "cores"))}`,
            `install -o root -g ${group} -m 755 ${quote(path.join(source, "clash-core-service"))} ${quote(path.join(destination, "clash-core-service"))}`,
            `install -o root -g ${group} -m 644 ${quote(path.join(source, "core-hashes.json"))} ${quote(path.join(destination, "core-hashes.json"))}`,
            `install -o root -g ${group} -m 600 ${quote(credentialFile)} ${quote(path.join(destination, "service-config.json"))}`,
            ...copies,
            `printf '%s' ${quote(serviceContent)} > ${quote(serviceFile)}`,
            `chown root:${group} ${quote(serviceFile)}`,
            `chmod 644 ${quote(serviceFile)}`
        ].join("; ");
    }
}
/** @param {NodeJS.Platform} platform */
function posixServiceDirectory(platform) {
    return new PosixServiceInstallPolicy(platform, require("node:path")).directory();
}
/** @param {PosixInstallRequest & {platform:NodeJS.Platform,path:Pick<typeof import('node:path'),'join'>}} request */
function buildPosixServiceInstall(request) {
    return new PosixServiceInstallPolicy(request.platform, request.path).build(request);
}
module.exports = { posixServiceDirectory, buildPosixServiceInstall, PosixServiceInstallPolicy };
