// @ts-check
"use strict";

const { ProfileDocumentPolicy } = require("./profile-document-policy");
const { parseProfileYaml } = require("../../../../shared/core/clash-core/profile-yaml");
/** @typedef {import("./profile-parser-types").ParserDependencies} ParserDependencies */
/** @typedef {import("./profile-parser-types").ProfileScript} ProfileScript */
/** @typedef {import("./profile-parser-types").ParserRule} ParserRule */
class ProfileProcessing {
    #documents = new ProfileDocumentPolicy();
    /** @param {ParserDependencies} deps @param {import("./profile-requests").ProfileRequests} requests */
    constructor(deps, requests) {
        this.requests = requests;
        this.store = deps.store;
        this.axios = deps.axios;
        this.fs = deps.fs;
        this.yaml = deps.yaml;
        this.cloneDeep = deps.cloneDeep;
        this.reduce = deps.reduce;
        this.shuffle = deps.shuffle;
        this.compileScript = deps.compileScript;
        this.Console = deps.Console;
        this.notify = deps.notify;
    }
    /** @param {string} source @param {string} [filename] */
    compileParser(source, filename) {
        // User-supplied CommonJS modules provide the documented parse method.
        return /** @type {ProfileScript} */ (this.compileScript(source, filename));
    }
    /** @param {string} url @param {string} content @param {boolean} [logToFile] @param {string} [time] */
    async parseProfile(url, content, logToFile = false, time) {
        /** @type {import("node:fs").WriteStream|undefined} */
        let logStream;
        /** @type {Promise<unknown>|undefined} */
        let logFinished;
        try {
            const files = this.store.state.app.profiles.files || [];
            const profile = (time ? files.find((item) => item.time === time && item.url === url) : undefined) || {
                url
            };
            const logPath = await this.store.dispatch("getParserLogPath");
            logStream = this.fs.createWriteStream(logPath);
            if (typeof logStream.once === "function") {
                const stream = logStream;
                logFinished = new Promise((resolve) => {
                    stream.once("finish", resolve);
                    stream.on("error", resolve);
                });
            }
            const logger = new this.Console(logStream);
            const context = {
                axios: this.axios,
                yaml: this.yaml,
                homeDir: this.store.state.app.clashPath,
                console: logToFile ? logger : console,
                notify: (/** @type {string} */ message, title = "", silent = true) =>
                    this.notify(message, title, silent)
            };
            /** @type {ParserRule[]} */
            let parsers = [];
            const parserText = this.store.state.app.settings.profileParsersText;
            if (parserText)
                try {
                    // Only explicitly configured actions can select scripts or files.
                    parsers = parseProfileYaml(this.yaml, parserText, { merge: false }).parsers || [];
                } catch (_error) {
                    /* Malformed optional parser settings leave the downloaded profile untransformed. */
                }
            const matched = parsers.filter((parser) =>
                parser.url ? parser.url === url : parser.reg ? new RegExp(parser.reg).test(url) : false
            );
            let result = content;
            for (const parser of matched) {
                if (parser.code) {
                    result = await this.compileParser(`'use strict';\n${parser.code}`).parse(result, context, profile);
                }
                if (parser.file) {
                    const fileContent = await this.fs.promises.readFile(parser.file, "utf-8");
                    if (/\.ya?ml$/.test(parser.file)) {
                        result = this.#documents.mergeProfileYaml(result, parseProfileYaml(this.yaml, fileContent), {
                            yaml: this.yaml,
                            cloneDeep: this.cloneDeep,
                            reduce: this.reduce,
                            shuffle: this.shuffle
                        });
                    } else if (/\.js$/.test(parser.file)) {
                        result = await this.compileParser(`'use strict';\n${fileContent}`, parser.file).parse(
                            result,
                            context,
                            profile
                        );
                    }
                }
                if (parser.yaml) {
                    const declarative = Object.hasOwn(parser.yaml, "<<")
                        ? parseProfileYaml(this.yaml, this.yaml.stringify(parser.yaml))
                        : parser.yaml;
                    result = this.#documents.mergeProfileYaml(result, declarative, {
                        yaml: this.yaml,
                        cloneDeep: this.cloneDeep,
                        reduce: this.reduce,
                        shuffle: this.shuffle
                    });
                }
                if (parser.remote) {
                    if (this.store.state.app.settings.allowRemoteProfileParsers !== true) {
                        throw new Error("Remote JavaScript profile parsers are disabled for security");
                    }
                    const { url: remoteUrl, cache = false } = parser.remote;
                    if (!remoteUrl) throw new Error("Remote parser url is required");
                    const response = await this.axios.get(remoteUrl, {
                        ...this.requests.certificateOptions(remoteUrl),
                        ...this.requests.downloadLimits(remoteUrl),
                        headers: { "cache-control": cache ? "max-age=3600" : "no-cache" }
                    });
                    if (response.status !== 200) {
                        throw new Error(`Remote parser download failed with status: ${response.status}`);
                    }
                    result = await this.compileParser(`'use strict';\n${response.data}`).parse(
                        result,
                        context,
                        profile
                    );
                }
            }
            return result;
        } catch (error) {
            throw {
                ...(error && typeof error === "object" ? error : {}),
                message: `[Parser Error] ${error instanceof Error ? error.message : String(error)}`
            };
        } finally {
            logStream?.end?.();
            if (logFinished) await logFinished;
        }
    }
}
module.exports = { ProfileProcessing };
