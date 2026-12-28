// @ts-check
"use strict";

/** @typedef {{key: string, value: unknown}} LogField */
/** @typedef {{level: string, message: string, time?: string, fields?: LogField[]}} CoreLog */
/** @typedef {{type: string, msg: string, time: string, fields: LogField[], id: string}} LogEntry */
/** @typedef {{readyState: number, on: (event: "message", receive: (payload: string) => void) => unknown, terminate: () => void}} LogClient */
/**
 * @typedef {{
 *     listData: LogEntry[];
 *     mode: string;
 *     client: LogClient | null;
 *     isActive?: boolean;
 *     isWindowShow?: boolean;
 *     isPaused?: boolean;
 *     clashStatus?: symbol;
 *     logLevel: number;
 *     settings: { logPreloadLineCount?: number };
 *     clashWSClient: (stream: string, parameters: string[]) => LogClient | null;
 *     parseLog: (log: CoreLog) => void;
 *     getMode: () => unknown;
 * }} LogView
 */
/** @typedef {{connectedStatus: symbol, timestamp: () => string, uniqueId: () => string, raw: (client: LogClient) => LogClient, normalize: (entry: object) => CoreLog, parseLine: (line: string) => CoreLog | null, read: (lines: number) => Promise<string>}} LogSessionDependencies */

// A cached route owns its stream and preload generation. Late native reads and
// socket messages cannot repopulate a retired or newly entered route session.
class LogSession {
    #dependencies;
    /** @type {WeakMap<LogView, object>} */
    #entries = new WeakMap();
    /** @param {LogSessionDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }
    /** @param {LogView} view @param {CoreLog} log */
    append(view, { level, message, time, fields = [] }) {
        view.listData = [
            ...view.listData,
            {
                type: level,
                msg: message,
                time: time || this.#dependencies.timestamp(),
                fields: fields.filter((field) => field.key !== "mode" || field.value !== view.mode),
                id: this.#dependencies.uniqueId()
            }
        ];
    }
    /** @param {LogView} view */
    open(view) {
        const dependencies = this.#dependencies;
        if (
            view.isActive === false ||
            view.isWindowShow === false ||
            view.isPaused ||
            (view.clashStatus && view.clashStatus !== dependencies.connectedStatus)
        )
            return;
        if (view.client && [0, 1].includes(view.client.readyState)) return;
        this.close(view);
        const client = view.clashWSClient("logs", [`level=${["info", "debug"][view.logLevel]}`, "format=structured"]);
        if (!client) return;
        client.on("message", (payload) => {
            if (view.client !== client) return;
            try {
                view.parseLog(dependencies.normalize(JSON.parse(payload)));
            } catch (_malformed) {
                console.error("failed to parse log");
            }
        });
        view.client = dependencies.raw(client);
    }
    /** @param {LogView} view */
    close(view) {
        const client = view.client;
        // Invalidate before termination, which may synchronously emit callbacks.
        view.client = null;
        client?.terminate();
    }
    /** @param {LogView} view */
    async enter(view) {
        const generation = {};
        this.#entries.set(view, generation);
        view.isActive = true;
        const current = () => view.isActive && this.#entries.get(view) === generation;
        const configured = view.settings.logPreloadLineCount;
        const count = configured !== undefined && configured >= 0 ? configured : 30;
        if (count > 0) {
            try {
                const contents = await this.#dependencies.read(count);
                if (!current()) return false;
                for (const line of contents.split("\n")) {
                    const log = this.#dependencies.parseLine(line);
                    if (log) view.parseLog(log);
                }
            } catch (_unavailable) {
                // Rotation or an unavailable log retains collected live entries.
            }
        }
        if (!current()) return false;
        view.getMode();
        this.open(view);
        return true;
    }
    /** @param {LogView} view */
    leave(view) {
        this.#entries.delete(view);
        view.isActive = false;
        this.close(view);
    }
    /** @param {LogView} view @param {{payload: string, type: string, time?: string}} log @returns {LogEntry} */
    parseString(view, { payload, type, time }) {
        const message = /^([^=]+)( .+=|$)/.exec(payload);
        const fields = [...payload.matchAll(/([^\s]+?)=([^=]+)(?= .+=|$)/g)].flatMap(([, key, value]) =>
            key === "mode" && value === view.mode
                ? []
                : [{ key: key.trim(), value: value.trim().replace(/^"|"$/g, "") }]
        );
        return {
            msg: message ? message[1].trim() : "",
            id: this.#dependencies.uniqueId(),
            type,
            fields,
            time: time || this.#dependencies.timestamp()
        };
    }
}

module.exports = { LogSession };
