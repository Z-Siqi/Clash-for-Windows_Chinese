// @ts-check
"use strict";

const { writeAtomicAsync } = require("../../../shared/core/storage/atomic-file");
const { BoundedTextReader } = require("../storage/read-bounded-text");
const CREDENTIAL_FILE = ".cfw-service-client.json";

/**
 * @typedef {{dataDirectory: string, token: string}} ServiceCredentials
 * @typedef {object} ServiceCredentialDependencies
 * @property {typeof import("node:fs")} fs
 * @property {typeof import("node:path")} path
 * @property {Pick<typeof import("node:crypto"), "randomBytes">} [crypto]
 * @property {(file: string) => void | Promise<void>} [protectFile]
 */
class ServiceCredentialStore {
    #dependencies;

    /** @param {ServiceCredentialDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }

    /** @param {unknown} value @param {string} folder @returns {ServiceCredentials} */
    #validate(value, folder) {
        if (
            typeof value !== "object" ||
            value === null ||
            !("dataDirectory" in value) ||
            value.dataDirectory !== folder ||
            !("token" in value) ||
            typeof value.token !== "string" ||
            !/^[a-f0-9]{64}$/.test(value.token)
        )
            throw Error("Invalid service credentials");
        return { dataDirectory: folder, token: value.token };
    }

    /** @param {string} value @returns {Promise<string>} */
    #realpath(value) {
        // Node's callback API retains the legacy spelling used by existing
        // Windows 8.3 credential bindings while keeping filesystem IO async.
        return new Promise((resolve, reject) =>
            this.#dependencies.fs.realpath(value, (error, resolved) => {
                if (error) reject(error);
                else resolve(resolved);
            })
        );
    }

    /** @param {string} home */
    async read(home) {
        const { fs, path } = this.#dependencies;
        const folder = await this.#realpath(home),
            file = path.join(folder, CREDENTIAL_FILE);
        if ((await this.#realpath(file)) !== file) throw Error("Redirected service credentials");
        return this.#validate(JSON.parse(await new BoundedTextReader({ fs, maxBytes: 65536 }).read(file)), folder);
    }

    /** @param {string} home */
    async create(home) {
        const { fs, path, protectFile } = this.#dependencies;
        const dataDirectory = await this.#realpath(home);
        const credentials = this.#newCredentials(dataDirectory),
            file = path.join(dataDirectory, CREDENTIAL_FILE);
        await writeAtomicAsync({ fs, path, file, content: JSON.stringify(credentials) });
        await protectFile?.(file);
        return { file, credentials };
    }

    /** @param {string} folder @returns {ServiceCredentials} */
    #newCredentials(folder) {
        if (!this.#dependencies.crypto) throw Error("Credential generation is unavailable");
        return { dataDirectory: folder, token: this.#dependencies.crypto.randomBytes(32).toString("hex") };
    }
}

/** @param {ServiceCredentialDependencies & {home: string}} options */
function readServiceCredentialsAsync(options) {
    return new ServiceCredentialStore(options).read(options.home);
}
/** @param {ServiceCredentialDependencies & {home: string}} options */
function createServiceCredentialsAsync(options) {
    return new ServiceCredentialStore(options).create(options.home);
}

module.exports = {
    CREDENTIAL_FILE,
    ServiceCredentialStore,
    readServiceCredentialsAsync,
    createServiceCredentialsAsync
};
