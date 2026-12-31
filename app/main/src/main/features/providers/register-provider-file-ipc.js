// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { mrsProviderPaths, profileField } = require("../../../shared/core/clash-core/profile-fields");
const { writeAtomicAsync } = require("../../../shared/core/storage/atomic-file");
const { profileSourceDigest } = require("../../../shared/core/storage/profile-source-digest");
const { readBoundedTextAsync } = require("../../core/storage/read-bounded-text");
const { createTranslator } = require("../../../shared/core/i18n/language");
const { DashboardDocumentLifetime } = require("../../core/native/dashboard-document-lifetime");
/** @typedef {import('../../core/native/authorized-ipc').MainIpcEvent} MainIpcEvent */
/** @typedef {"proxy"|"rule"} ProviderKind */
/** @typedef {{path?:unknown,format?:unknown,type?:unknown}} ProviderDefinition */
/** @typedef {Partial<Record<"proxy-providers"|"rule-providers",Record<string,ProviderDefinition>>>} ProviderCollections */
/** @typedef {{kind:ProviderKind,name:string,configuredPath:string,home:string,target:string,binary:boolean}} ProviderIdentity */
/** @typedef {{home?:unknown,kind?:unknown,name?:unknown,hash?:unknown,source?:unknown,expectedDigest?:unknown}} ProviderRequest */
/** @typedef {import('../../core/native/dashboard-document-lifetime').DocumentOwner & {mainFrame:unknown}} ProviderOwner */
/** @typedef {{lifetime:DashboardDocumentLifetime,generation:number}} ProviderDocument */
/** @typedef {{fs:typeof import("node:fs"),path:typeof import("node:path"),app:{getPath:(name:"home"|"exe")=>string},platform?:NodeJS.Platform}} ProviderPathDependencies */
/**
 * @typedef {ProviderPathDependencies & {getMainWindow:()=>{webContents:ProviderOwner}|null|undefined,
 * getProviders:()=>ProviderCollections,dialog:{showOpenDialog:(window:unknown,options:{title:string,
 * buttonLabel:string,defaultPath:string,properties:string[]})=>Promise<{canceled:boolean,filePaths:string[]}>},
 * shell:{openPath:(file:string)=>unknown,showItemInFolder:(file:string)=>unknown},
 * getLanguage?:()=>{selectProviderFile:()=>string,open:()=>string}}} ProviderFileDependencies
 */

/** Owns the fixed home/cache namespace and canonical local-file boundary. */
class ProviderPathPolicy {
    #dependencies;
    #homes;
    /** @param {ProviderPathDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
        const { app, path } = dependencies;
        this.#homes = [
            path.resolve(app.getPath("home"), ".config", "clash"),
            path.resolve(app.getPath("exe"), "..", "data")
        ];
    }
    /** @param {string} value */
    normalize(value) {
        return (this.#dependencies.platform || process.platform) === "win32" ? value.toLowerCase() : value;
    }
    /** @param {unknown} value */
    homeName(value) {
        if (
            typeof value !== "string" ||
            !this.#homes.some((home) => this.normalize(home) === this.normalize(this.#dependencies.path.resolve(value)))
        )
            throw Error("Invalid provider home");
        return value;
    }
    /** @param {string} file @returns {Promise<string>} */
    canonical(file) {
        const { fs, platform = process.platform } = this.#dependencies;
        if (platform !== "win32") return fs.promises.realpath(file);
        // The callback API retains the established Windows 8.3 spelling used
        // by the synchronous path guard. It still performs asynchronous IO.
        return new Promise((resolve, reject) => {
            fs.realpath(file, (error, value) => (error ? reject(error) : resolve(value)));
        });
    }
    /** @param {unknown} value */
    home(value) {
        return this.canonical(this.homeName(value));
    }
    /** @param {string} file */
    async optionalPath(file) {
        try {
            return await this.canonical(file);
        } catch (error) {
            if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
            throw error;
        }
    }
    /** @param {string} home @param {ProviderKind} kind @param {unknown} hash */
    async cacheFile(home, kind, hash) {
        if (typeof hash !== "string" || !/^[a-f\d]{32}$/.test(hash)) throw Error("Invalid provider cache identity");
        const { path } = this.#dependencies,
            target = path.join(home, "providers", kind, `${hash}.yaml`),
            folder = path.dirname(target);
        const directory = await this.optionalPath(folder);
        if (directory && this.normalize(directory) !== this.normalize(folder))
            throw Error("Redirected provider cache directory");
        const file = await this.optionalPath(target);
        if (file && this.normalize(file) !== this.normalize(target)) throw Error("Redirected provider cache");
        return { target, exists: Boolean(file) };
    }
    /** @param {string} target */
    async localFile(target) {
        const real = await this.canonical(target);
        if (
            this.normalize(real) !== this.normalize(target) ||
            !(await this.#dependencies.fs.promises.stat(real)).isFile()
        )
            throw Error("Invalid provider file");
        return real;
    }
    // A stale cache can outlive its original definition. MRS uses a Zstandard
    // frame even when the cache filename is a URL hash ending in .yaml.
    /** @param {Buffer} bytes */
    static assertTextBytes(bytes) {
        if (bytes.length >= 4 && bytes.readUInt32LE() === 0xfd2fb528) throw Error("Binary provider");
    }
    /** @param {string} target */
    async assertTextFile(target) {
        const { fs } = this.#dependencies;
        const handle = await fs.promises.open(target, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
        try {
            if (!(await handle.stat()).isFile()) throw Error("Invalid provider file");
            const prefix = Buffer.alloc(4);
            const { bytesRead } = await handle.read(prefix, 0, prefix.length, 0);
            ProviderPathPolicy.assertTextBytes(prefix.subarray(0, bytesRead));
        } finally {
            await handle.close();
        }
    }
}

/** Owns current-provider identity, native consent and per-file operation ordering. */
class ProviderFileService {
    #dependencies;
    #paths;
    /** @type {Set<string>} */
    #grants = new Set();
    /** @type {Map<string,Promise<void>>} */
    #queues = new Map();
    /** @type {WeakMap<ProviderOwner,DashboardDocumentLifetime>} */
    #documents = new WeakMap();
    /** @type {ProviderOwner|undefined} */
    #grantOwner;
    /** @param {ProviderFileDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
        this.#paths = new ProviderPathPolicy(dependencies);
    }
    /** @param {MainIpcEvent} event @param {ProviderDocument} [document] */
    #authorize(event, document) {
        const window = this.#dependencies.getMainWindow();
        if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame)
            throw Error("Invalid provider sender");
        if (document && document.lifetime.generation !== document.generation)
            throw Error("Provider document was retired");
        return window;
    }
    /** @param {ProviderOwner} owner @returns {ProviderDocument} */
    #document(owner) {
        if (this.#grantOwner !== owner) {
            this.#grants.clear();
            this.#grantOwner = owner;
        }
        let lifetime = this.#documents.get(owner);
        if (!lifetime) {
            lifetime = new DashboardDocumentLifetime(owner, () => {
                if (this.#grantOwner === owner) this.#grants.clear();
            });
            this.#documents.set(owner, lifetime);
        }
        return { lifetime, generation: lifetime.generation };
    }
    /** @param {string} home @param {unknown} kind @param {unknown} name @returns {ProviderIdentity} */
    #identity(home, kind, name) {
        if ((kind !== "proxy" && kind !== "rule") || typeof name !== "string") throw Error("Invalid provider identity");
        const active = this.#dependencies.getProviders();
        const providers = active[`${kind}-providers`] || {};
        const provider = Object.hasOwn(providers, name) ? providers[name] : undefined;
        const configuredPath = profileField(provider, "path");
        if (typeof configuredPath !== "string" || profileField(provider, "type") === "inline")
            throw Error("Unknown active provider");
        const target = this.#dependencies.path.resolve(home, configuredPath);
        const binary = mrsProviderPaths(active["rule-providers"], (file) =>
            this.#paths.normalize(this.#dependencies.path.resolve(home, file))
        ).has(this.#paths.normalize(target));
        return { home, kind, name, configuredPath, target, binary };
    }
    /** @param {ProviderIdentity} identity */
    #assertCurrent(identity) {
        const current = this.#identity(identity.home, identity.kind, identity.name);
        if (
            current.binary !== identity.binary ||
            this.#paths.normalize(current.target) !== this.#paths.normalize(identity.target)
        )
            throw Error("Provider identity changed");
    }
    /** @param {MainIpcEvent} event @param {unknown} operation @param {ProviderRequest} request */
    async execute(event, operation, request = {}) {
        try {
            const window = this.#authorize(event);
            const document = this.#document(window.webContents);
            const homeName = this.#paths.homeName(request.home);
            const { expectedDigest } = request;
            if (
                expectedDigest !== undefined &&
                (operation !== "write" || typeof expectedDigest !== "string" || !/^[0-9a-f]{64}$/.test(expectedDigest))
            )
                throw Error("Invalid provider comparison");
            if (operation === "find-cache" || operation === "reveal-cache") {
                const home = await this.#paths.home(homeName);
                for (const kind of /** @type {ProviderKind[]} */ (["proxy", "rule"])) {
                    const file = await this.#paths.cacheFile(home, kind, request.hash);
                    if (!file.exists) continue;
                    this.#authorize(event, document);
                    if (operation === "reveal-cache") this.#dependencies.shell.showItemInFolder(file.target);
                    return { ok: true, value: kind };
                }
                return { ok: true, value: null };
            }
            if (operation !== "read" && operation !== "write" && operation !== "open" && operation !== "reveal")
                throw Error("Invalid provider operation");
            if (
                operation === "write" &&
                (typeof request.source !== "string" || Buffer.byteLength(request.source) > 33554432)
            )
                throw Error("Invalid provider source");
            const identity = this.#identity(homeName, request.kind, request.name);
            if (identity.binary && operation !== "reveal") throw Error("Binary provider");
            const key = this.#paths.normalize(identity.target);
            const previous = this.#queues.get(key) || Promise.resolve();
            const source = request.source;
            const task = previous.then(() =>
                this.#operate(event, window, operation, identity, source, document, expectedDigest)
            );
            const settled = task.then(
                () => undefined,
                () => undefined
            );
            this.#queues.set(key, settled);
            try {
                return { ok: true, value: await task };
            } finally {
                if (this.#queues.get(key) === settled) this.#queues.delete(key);
            }
        } catch (_error) {
            return { ok: false, error: "Provider file operation failed" };
        }
    }
    /** @param {MainIpcEvent} event @param {unknown} window @param {"read"|"write"|"open"|"reveal"} operation @param {ProviderIdentity} identity @param {unknown} source @param {ProviderDocument} document @param {string} [expectedDigest] */
    async #operate(event, window, operation, identity, source, document, expectedDigest) {
        this.#authorize(event, document);
        this.#assertCurrent(identity);
        const { fs, path, dialog, shell, getLanguage } = this.#dependencies;
        const home = await this.#paths.home(identity.home),
            target = path.resolve(home, identity.configuredPath);
        const relative = path.relative(home, target).replace(/\\/g, "/");
        const cached = new RegExp(`^providers/${identity.kind}/[a-f\\d]{32}\\.yaml$`).test(relative);
        if (cached) await this.#paths.cacheFile(home, identity.kind, path.basename(target, ".yaml"));
        else {
            const real = await this.#paths.localFile(target),
                grant = `${identity.kind}\0${identity.name}\0${this.#paths.normalize(real)}`;
            if (!this.#grants.has(grant)) {
                const labels = getLanguage?.(),
                    fallback = createTranslator(1);
                const selection = await dialog.showOpenDialog(window, {
                    title: labels ? labels.selectProviderFile() : String(fallback.t("selectProviderFile")),
                    buttonLabel: labels ? labels.open() : String(fallback.t("open")),
                    defaultPath: real,
                    properties: ["openFile"]
                });
                if (
                    selection.canceled ||
                    selection.filePaths.length !== 1 ||
                    this.#paths.normalize(await this.#paths.canonical(selection.filePaths[0])) !==
                        this.#paths.normalize(real)
                )
                    throw Error("Provider file was not selected");
                this.#authorize(event, document);
                this.#assertCurrent(identity);
                if (this.#paths.normalize(await this.#paths.localFile(target)) !== this.#paths.normalize(real))
                    throw Error("Provider file changed");
                this.#authorize(event, document);
                this.#grants.add(grant);
            }
            if (this.#paths.normalize(await this.#paths.localFile(target)) !== this.#paths.normalize(real))
                throw Error("Provider file changed");
        }
        this.#authorize(event, document);
        this.#assertCurrent(identity);
        if (operation === "reveal") return shell.showItemInFolder(target);
        const readText = () =>
            readBoundedTextAsync({ fs, file: target, validateBytes: ProviderPathPolicy.assertTextBytes });
        if (operation === "read") {
            // A refresh may replace the cache. Inspect the very bytes being
            // decoded and check ownership again before returning the result.
            const text = await readText();
            this.#authorize(event, document);
            this.#assertCurrent(identity);
            return text;
        }
        const verifyTarget = async () => {
            // The core refreshes its cache outside this process's write queue.
            if (expectedDigest !== undefined && (await profileSourceDigest(await readText())) !== expectedDigest)
                throw Error("Provider contents changed");
            await this.#paths.assertTextFile(target);
            this.#authorize(event, document);
            this.#assertCurrent(identity);
        };
        if (operation === "write") {
            if (typeof source !== "string") throw Error("Invalid provider source");
            await writeAtomicAsync({ fs, path, file: target, content: source, verifyTarget });
            return undefined;
        }
        await verifyTarget();
        return shell.openPath(target);
    }
}
/** @param {ProviderFileDependencies & {ipcMain:Pick<import('../../core/native/authorized-ipc').MainIpcTransport,"handle">}} dependencies */
function registerProviderFileIpc(dependencies) {
    const service = new ProviderFileService(dependencies);
    dependencies.ipcMain.handle(IPC_CHANNELS.PROVIDER_FILE, (event, operation, request) =>
        service.execute(event, operation, /** @type {ProviderRequest|undefined} */ (request))
    );
    return service;
}
module.exports = { ProviderPathPolicy, ProviderFileService, registerProviderFileIpc };
