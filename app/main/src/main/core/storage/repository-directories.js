// @ts-check
"use strict";

/** @typedef {{fs:typeof import('node:fs'),path:typeof import('node:path'),platform:string,allowedHomes:string[],loadSettings:(home:string)=>Promise<Record<string,unknown>>}} DirectoryDependencies */

/** Authorizes application homes and the persisted custom profile directory. */
class RepositoryDirectories {
    /** @param {DirectoryDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
    }
    /** @param {string} value */
    normalize(value) {
        return this.dependencies.platform === "win32" ? value.toLowerCase() : value;
    }
    /** @param {unknown} value @param {boolean} [initialize] */
    async home(value, initialize = false) {
        const { fs, path, allowedHomes } = this.dependencies;
        if (
            typeof value !== "string" ||
            !allowedHomes.some((home) => this.normalize(home) === this.normalize(path.resolve(value)))
        )
            throw Error("Unsupported application data directory");
        if (initialize) await fs.promises.mkdir(value, { recursive: true });
        return fs.promises.realpath(value);
    }
    /** @param {string} folder @param {string} name */
    async localFile(folder, name) {
        const { fs, path } = this.dependencies;
        const file = path.join(folder, name);
        try {
            const resolved = await fs.promises.realpath(file);
            if (this.normalize(path.dirname(resolved)) !== this.normalize(folder))
                throw Error("Repository file escapes its data directory");
        } catch (error) {
            if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
        }
        return file;
    }
    /** @param {string} home @param {unknown} value */
    async profiles(home, value) {
        const { fs, path, loadSettings } = this.dependencies;
        await this.localFile(home, "cfw-settings.yaml");
        const custom = (await loadSettings(home)).profilePath;
        const configured = typeof custom === "string" && custom ? custom : path.join(home, "profiles");
        if (
            typeof value !== "string" ||
            this.normalize(path.resolve(value)) !== this.normalize(path.resolve(configured))
        )
            throw Error("Unsupported profiles directory");
        const resolved = path.resolve(configured);
        await fs.promises.mkdir(resolved, { recursive: true });
        const folder = await fs.promises.realpath(resolved);
        if (!custom && this.normalize(folder) !== this.normalize(resolved))
            throw Error("Default profiles directory escapes its home");
        await this.localFile(folder, "list.yml");
        return folder;
    }
    /** @param {string} directory @param {{isDefault:boolean}} options */
    async validateProfiles(directory, { isDefault }) {
        const { fs, path } = this.dependencies;
        await fs.promises.mkdir(directory, { recursive: true });
        const folder = await fs.promises.realpath(directory);
        if (isDefault && this.normalize(folder) !== this.normalize(path.resolve(directory)))
            throw Error("Default profiles directory escapes its home");
        await this.localFile(folder, "list.yml");
        return folder;
    }
    /** @param {string} directory @param {{isDefault:boolean}} options @param {{uuid:()=>string,loadProfiles:(folder:string)=>Promise<unknown>}} validation */
    async probeProfiles(directory, options, { uuid, loadProfiles }) {
        const { fs, path } = this.dependencies;
        const folder = await this.validateProfiles(directory, options);
        try {
            await fs.promises.access(path.join(folder, "list.yml"));
            await loadProfiles(folder);
        } catch (error) {
            if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
        }
        const probe = path.join(folder, `.cfw-directory-check-${uuid()}`);
        const descriptor = await fs.promises.open(probe, "wx");
        try {
            await descriptor.close();
        } finally {
            await fs.promises.unlink(probe);
        }
    }
}
module.exports = { RepositoryDirectories };
