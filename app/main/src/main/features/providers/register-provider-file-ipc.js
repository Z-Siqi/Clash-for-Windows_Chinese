// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { writeAtomicAsync } = require("../../../shared/core/storage/atomic-file");
const { readBoundedTextAsync } = require("../../core/storage/read-bounded-text");
const { createTranslator } = require("../../../shared/core/i18n/language");
const { DashboardDocumentLifetime } = require("../../core/native/dashboard-document-lifetime");
/** @typedef {import('../../core/native/authorized-ipc').MainIpcEvent} MainIpcEvent */
/** @typedef {"proxy"|"rule"} ProviderKind */
/** @typedef {{path?:unknown}} ProviderDefinition */
/** @typedef {Partial<Record<"proxy-providers"|"rule-providers",Record<string,ProviderDefinition>>>} ProviderCollections */
/** @typedef {{kind:ProviderKind,name:string,configuredPath:string,home:string,target:string}} ProviderIdentity */
/** @typedef {{home?:unknown,kind?:unknown,name?:unknown,hash?:unknown,source?:unknown}} ProviderRequest */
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
        const providers = this.#dependencies.getProviders()[`${kind}-providers`] || {};
        const provider = Object.hasOwn(providers, name) ? providers[name] : undefined;
        if (!provider || typeof provider.path !== "string") throw Error("Unknown active provider");
        return {
            home,
            kind,
            name,
            configuredPath: provider.path,
            target: this.#dependencies.path.resolve(home, provider.path)
        };
    }
    /** @param {ProviderIdentity} identity */
    #assertCurrent(identity) {
        const current = this.#identity(identity.home, identity.kind, identity.name);
        if (this.#paths.normalize(current.target) !== this.#paths.normalize(identity.target))
            throw Error("Provider identity changed");
    }
    /** @param {MainIpcEvent} event @param {unknown} operation @param {ProviderRequest} request */
    async execute(event, operation, request = {}) {
        try {
            const window = this.#authorize(event);
            const document = this.#document(window.webContents);
            const homeName = this.#paths.homeName(request.home);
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
            if (operation !== "read" && operation !== "write" && operation !== "open")
                throw Error("Invalid provider operation");
            if (
                operation === "write" &&
                (typeof request.source !== "string" || Buffer.byteLength(request.source) > 33554432)
            )
                throw Error("Invalid provider source");
            const identity = this.#identity(homeName, request.kind, request.name);
            const key = this.#paths.normalize(identity.target);
            const previous = this.#queues.get(key) || Promise.resolve();
            const source = request.source;
            const task = previous.then(() => this.#operate(event, window, operation, identity, source, document));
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
    /** @param {MainIpcEvent} event @param {unknown} window @param {"read"|"write"|"open"} operation @param {ProviderIdentity} identity @param {unknown} source @param {ProviderDocument} document */
    async #operate(event, window, operation, identity, source, document) {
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
        if (operation === "read") return readBoundedTextAsync({ fs, file: target });
        if (operation === "write") {
            if (typeof source !== "string") throw Error("Invalid provider source");
            await writeAtomicAsync({ fs, path, file: target, content: source });
            return undefined;
        }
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
