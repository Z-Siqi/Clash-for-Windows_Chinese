// @ts-check
"use strict";

const { writeAtomicAsync } = require("./atomic-file");

/** @typedef {{fs: typeof import("node:fs"), path: typeof import("node:path"), yaml: Pick<typeof import("yaml"),"parseDocument">}} YamlDependencies */
/** @typedef {YamlDependencies & {file:string,key:string,value:unknown}} YamlUpdate */
/** @typedef {{authorize:()=>Promise<void>,matches:(current:unknown)=>boolean}} YamlEditCondition */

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
    /** @param {string} source @param {string} key @param {unknown} value @param {YamlEditCondition} [condition] */
    replace(source, key, value, condition) {
        const document = this.yaml.parseDocument(source);
        if (document.errors && document.errors.length) throw document.errors[0];
        if (condition && !condition.matches(document.get(key))) throw Error("Configuration value changed");
        document.set(key, value);
        return document.toString();
    }
    /** @param {string} file @param {string} key @param {unknown} value @param {YamlEditCondition} [condition] */
    async updateAsync(file, key, value, condition) {
        const target = this.path.resolve(file);
        const previous = YamlFile.pending.get(target) || Promise.resolve();
        const task = previous.then(async () => {
            await condition?.authorize();
            const source = await this.fs.promises.readFile(target, "utf8");
            const content = this.replace(source, key, value, condition);
            // The queue orders our writes only. An external editor can change
            // another key or a comment while the temporary file is flushed.
            const verifyTarget = condition
                ? async () => {
                      await condition.authorize();
                      if ((await this.fs.promises.readFile(target, "utf8")) !== source)
                          throw Error("Configuration file changed");
                  }
                : undefined;
            await writeAtomicAsync({ fs: this.fs, path: this.path, file: target, content, verifyTarget });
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
