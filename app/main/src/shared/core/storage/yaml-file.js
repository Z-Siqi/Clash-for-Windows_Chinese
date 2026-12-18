// @ts-check
"use strict";

const { writeAtomicAsync } = require("./atomic-file");

/** @typedef {{fs: typeof import("node:fs"), path: typeof import("node:path"), yaml: Pick<typeof import("yaml"),"parseDocument">}} YamlDependencies */
/** @typedef {YamlDependencies & {file:string,key:string,value:unknown}} YamlUpdate */

class YamlFile {
    // IPC requests can construct separate repository instances for the same file.
    /** @type {Map<string,Promise<void>>} */
    static pending = new Map();
    /** @param {YamlDependencies} dependencies */
    constructor({ fs, path, yaml }) {
        this.fs = fs;
        this.path = path;
        this.yaml = yaml;
    }
    /** @param {string} source @param {string} key @param {unknown} value */
    replace(source, key, value) {
        const document = this.yaml.parseDocument(source);
        if (document.errors && document.errors.length) throw document.errors[0];
        document.set(key, value);
        return document.toString();
    }
    /** @param {string} file @param {string} key @param {unknown} value */
    async updateAsync(file, key, value) {
        const target = this.path.resolve(file);
        const previous = YamlFile.pending.get(target) || Promise.resolve();
        const task = previous.then(async () => {
            const content = this.replace(await this.fs.promises.readFile(target, "utf8"), key, value);
            await writeAtomicAsync({ fs: this.fs, path: this.path, file: target, content });
        });
        const settled = task.catch(() => {
            /* A failed update preserves the previous document and permits a later retry. */
        });
        YamlFile.pending.set(target, settled);
        try {
            await task;
        } finally {
            if (YamlFile.pending.get(target) === settled) YamlFile.pending.delete(target);
        }
    }
}

/** @param {YamlUpdate} options */
function updateYamlValueAsync(options) {
    return new YamlFile(options).updateAsync(options.file, options.key, options.value);
}
module.exports = { YamlFile, updateYamlValueAsync };
