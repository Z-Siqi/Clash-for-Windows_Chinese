// @ts-check
"use strict";

const { format } = require("node:util");
const { applicationConsole, createApplicationConsole } = require("../../core/native/application-console");

/** @typedef {"info"|"warn"|"error"|"debug"|"verbose"|"silly"} LogLevel */
/** @typedef {{data:unknown[],date:Date,level:LogLevel}} LogMessage */
/** @typedef {{fs:Pick<typeof import("node:fs/promises"),"mkdir"|"stat"|"appendFile"|"rename"|"readdir"|"unlink">,path:typeof import("node:path"),file:string,console?:Pick<Console,"info"|"warn"|"error"|"debug">,streams?:Pick<NodeJS.Process,"stdout"|"stderr">,getSensitiveValues?:()=>unknown[],now?:()=>Date,maxBytes?:number,capacity?:number}} LogDependencies */

/** @param {Date} date */
function localDay(date) {
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
        .map((value) => String(value).padStart(2, "0"))
        .join("-");
}

/** Resolve the same default main.log location used by electron-log. */
function applicationLogPath(
    /** @type {typeof import("node:path")} */ path,
    /** @type {string} */ platform,
    /** @type {string} */ home,
    /** @type {string} */ userData,
    /** @type {string} */ appName
) {
    return platform === "darwin"
        ? path.join(home, "Library", "Logs", appName, "main.log")
        : path.join(userData, "logs", "main.log");
}

/**
 * Serializes file writes and rotation. The caller owns shutdown and awaits
 * flush after core shutdown has finished producing messages.
 */
class AsyncApplicationLog {
    #deps;
    /** @type {{text:string, day:string}[]} */
    #queue = [];
    #day = "";
    /** @type {Promise<void>|undefined} */
    #worker;
    /** @type {number|undefined} */
    #size;
    #dropped = 0;
    #closed = false;
    #output;
    /** @param {LogDependencies} dependencies */
    constructor(dependencies) {
        this.#deps = dependencies;
        this.#output = dependencies.console
            ? createApplicationConsole(dependencies.console, dependencies.streams)
            : applicationConsole;
        // These transport properties are used by the application log IPC.
        this.transports = {
            console: {
                /** @type {((message:LogMessage)=>unknown)|undefined} */
                format: undefined
            },
            file: {
                /** @type {((message:LogMessage)=>unknown)|undefined} */
                format: undefined,
                getFile: () => ({ path: dependencies.file })
            }
        };
    }
    /** @param {string} text */
    #redact(text) {
        for (const value of this.#deps.getSensitiveValues?.() || [])
            if (typeof value === "string" && value) text = text.split(value).join("<redacted>");
        return text;
    }
    /** @param {LogLevel} level @param {unknown[]} data */
    #write(level, data) {
        if (this.#closed) return;
        const date = this.#deps.now?.() || new Date();
        // Format and redact before enqueueing so credentials cannot enter the queue.
        const clean = this.#redact(format(...data)).slice(0, 65536);
        const message = { data: [clean], date, level };
        const consoleOutput = this.transports.console.format?.(message) ?? clean;
        const consoleText = this.#redact(
            Array.isArray(consoleOutput) ? format(...consoleOutput) : format(consoleOutput)
        );
        const output = this.#redact(
            format(this.transports.file.format?.(message) ?? `[${date.toISOString()}] [${level}] ${clean}`)
        );
        const method =
            level === "error"
                ? "error"
                : level === "warn"
                  ? "warn"
                  : ["debug", "verbose", "silly"].includes(level)
                    ? "debug"
                    : "info";
        this.#output[method](consoleText);
        if (this.#queue.length >= (this.#deps.capacity || 256)) {
            this.#dropped++;
            return;
        }
        this.#queue.push({ text: output + "\n", day: localDay(date) });
        this.#start();
    }
    #start() {
        if (this.#worker) return;
        // Defer until the worker is installed, including for synchronous test adapters.
        this.#worker = Promise.resolve()
            .then(() => this.#drain())
            .finally(() => {
                this.#worker = undefined;
                if (this.#queue.length) this.#start();
            });
    }
    async #drain() {
        while (this.#queue.length) {
            const line = this.#queue.shift();
            if (!line) continue;
            try {
                await this.#append(line.text, line.day);
            } catch (_error) {
                this.#size = undefined;
                this.#output.warn("Could not write application log");
            }
        }
        if (this.#dropped) {
            this.#output.warn("Application log queue overflow", this.#dropped);
            this.#dropped = 0;
        }
    }
    /** @param {string} line @param {string} day */
    async #append(line, day) {
        const { fs, path, file } = this.#deps;
        if (this.#size === undefined) {
            await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
            try {
                const previous = await fs.stat(file);
                this.#size = previous.size;
                this.#day = localDay(previous.mtime);
            } catch (error) {
                if (!(error instanceof Error) || !("code" in error) || error.code !== "ENOENT") throw error;
                this.#size = 0;
            }
        }
        if (this.#size && this.#day !== day) {
            const folder = path.dirname(file);
            await fs.rename(file, path.join(folder, `main.${this.#day}.log`));
            this.#size = 0;
            // Keep a bounded week of daily archives alongside the size backup.
            const names = await fs.readdir(folder).catch(() => []);
            const archives = names.filter((name) => /^main\.\d{4}-\d{2}-\d{2}\.log$/.test(name)).sort();
            for (const name of archives.slice(0, -7)) await fs.unlink(path.join(folder, name)).catch(() => undefined);
        }
        this.#day = day;
        const bytes = Buffer.byteLength(line);
        if (this.#size > 0 && this.#size + bytes > (this.#deps.maxBytes || 1024 * 1024)) {
            const parts = path.parse(file);
            await fs.rename(file, path.join(parts.dir, parts.name + ".old" + parts.ext));
            this.#size = 0;
        }
        await fs.appendFile(file, line, { encoding: "utf8", mode: 0o600 });
        this.#size += bytes;
    }
    /** @param {...unknown} data */ info(...data) {
        this.#write("info", data);
    }
    /** @param {...unknown} data */ warn(...data) {
        this.#write("warn", data);
    }
    /** @param {...unknown} data */ error(...data) {
        this.#write("error", data);
    }
    /** @param {...unknown} data */ debug(...data) {
        this.#write("debug", data);
    }
    /** @param {...unknown} data */ verbose(...data) {
        this.#write("verbose", data);
    }
    /** @param {...unknown} data */ silly(...data) {
        this.#write("silly", data);
    }
    async flush() {
        while (this.#worker) await this.#worker;
    }
    async close() {
        this.#closed = true;
        await this.flush();
    }
}

module.exports = { AsyncApplicationLog, applicationLogPath };
