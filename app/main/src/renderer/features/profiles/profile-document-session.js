// @ts-check
"use strict";

const { parseProfileYaml } = require("../../../shared/core/clash-core/profile-yaml");
const { editProfileSource } = require("./profile-source");

/** @typedef {Record<string, unknown>} ProfileDocument */
/** @typedef {{profilesPath: string, profileName: string}} DocumentView */
/** @typedef {{readProfile: (folder: string, name: string) => Promise<string> | string, writeProfile: (folder: string, name: string, source: string,editor?:"editor",expectedSource?:string) => Promise<unknown> | unknown}} DocumentRepository */
/** @typedef {{repository: DocumentRepository, codec: typeof import("yaml")}} DocumentDependencies */
/** @typedef {{active: boolean, read: number}} DocumentLifetime */
/** @typedef {{folder: string, name: string, current: () => boolean}} DocumentOperation */

// Graphical editors share one IO lifetime policy. Awaited reads and dialogs
// cannot redirect accepted writes into another profile or a retired editor.
class ProfileDocumentSession {
    /** @type {WeakMap<DocumentRepository, Map<string, Promise<boolean>>>} */
    static #repositoryWrites = new WeakMap();
    #repository;
    #codec;
    /** @type {WeakMap<DocumentView, DocumentLifetime>} */
    #lifetimes = new WeakMap();
    /** @type {WeakMap<DocumentView, DocumentOperation & {source:string}>} */
    #loaded = new WeakMap();
    /** @type {Map<string, Promise<boolean>>} */
    #writes;
    /** @param {DocumentDependencies} dependencies */
    constructor({ repository, codec }) {
        this.#repository = repository;
        this.#codec = codec;
        let writes = ProfileDocumentSession.#repositoryWrites.get(repository);
        if (!writes) {
            writes = new Map();
            ProfileDocumentSession.#repositoryWrites.set(repository, writes);
        }
        this.#writes = writes;
    }
    /** @param {DocumentView} view */
    activate(view) {
        this.#loaded.delete(view);
        this.#lifetimes.set(view, { active: true, read: 0 });
    }
    /** @param {DocumentView} view */
    retire(view) {
        this.#loaded.delete(view);
        this.#lifetimes.set(view, { active: false, read: 0 });
    }
    /** @param {DocumentView} view @returns {DocumentOperation} */
    capture(view) {
        let lifetime = this.#lifetimes.get(view);
        if (!lifetime) {
            lifetime = { active: true, read: 0 };
            this.#lifetimes.set(view, lifetime);
        }
        const owned = lifetime,
            folder = view.profilesPath,
            name = view.profileName;
        return {
            folder,
            name,
            current: () =>
                owned.active &&
                this.#lifetimes.get(view) === owned &&
                view.profilesPath === folder &&
                view.profileName === name
        };
    }
    /** @param {string} source @returns {ProfileDocument} */
    #parse(source) {
        const document = parseProfileYaml(this.#codec, source);
        if (!document || typeof document !== "object" || Array.isArray(document))
            throw Error("Profile must contain a YAML mapping");
        return /** @type {ProfileDocument} */ (document);
    }
    /** @param {DocumentView} view */
    isLoaded(view) {
        return this.#loaded.get(view)?.current() === true;
    }
    /** @param {DocumentOperation} operation */
    #key(operation) {
        return JSON.stringify([operation.folder, operation.name]);
    }
    /** @param {DocumentView} view @returns {Promise<ProfileDocument | null>} */
    async read(view) {
        const operation = this.capture(view);
        if (!operation.current()) return null;
        this.#loaded.delete(view);
        const lifetime = this.#lifetimes.get(view);
        if (!lifetime) return null;
        const read = ++lifetime.read;
        const current = () => operation.current() && lifetime.read === read;
        try {
            // A reload observes all saves accepted before it, even if native IO
            // has not finished. Failed writes still allow a fresh disk read.
            const saving = this.#writes.get(this.#key(operation));
            if (saving) await saving.catch(() => false);
            if (!current()) return null;
            const source = await this.#repository.readProfile(operation.folder, operation.name);
            if (!current()) return null;
            const document = this.#parse(source);
            this.#loaded.set(view, { ...operation, source });
            return document;
        } catch (error) {
            if (!current()) return null;
            throw error;
        }
    }
    /** @param {DocumentOperation} operation @param {() => Promise<boolean>} work */
    #enqueue(operation, work) {
        const key = this.#key(operation);
        const previous = this.#writes.get(key) || Promise.resolve(false);
        const run = () => (operation.current() ? work() : false);
        const result = previous.then(run, run);
        this.#writes.set(key, result);
        const release = () => {
            if (this.#writes.get(key) === result) this.#writes.delete(key);
        };
        result.then(release, release);
        return result;
    }
    /** @param {DocumentView} view @param {ProfileDocument} document */
    async write(view, document) {
        const operation = this.capture(view);
        const loaded = this.#loaded.get(view);
        if (!loaded?.current()) return false;
        // Capture text at the Save click, before later edits mutate the form.
        const source = editProfileSource(this.#codec, loaded.source, document);
        return this.#enqueue(operation, async () => {
            await this.#repository.writeProfile(operation.folder, operation.name, source, "editor", loaded.source);
            loaded.source = source;
            return operation.current();
        });
    }
    /** @param {DocumentView} view @param {(document: ProfileDocument) => void} change */
    update(view, change) {
        const operation = this.capture(view);
        return this.#enqueue(operation, async () => {
            const source = await this.#repository.readProfile(operation.folder, operation.name);
            if (!operation.current()) return false;
            const document = this.#parse(source);
            change(document);
            const output = editProfileSource(this.#codec, source, document);
            await this.#repository.writeProfile(operation.folder, operation.name, output, "editor", source);
            return operation.current();
        });
    }
}

module.exports = { ProfileDocumentSession };
