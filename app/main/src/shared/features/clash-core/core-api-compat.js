// @ts-check
"use strict";

const LEVELS = Object.freeze({
    ERR: "error",
    WRN: "warn",
    INF: "info",
    DBG: "debug",
    TRC: "trace",
    FTL: "fatal"
});

/** @param {string} value */
function logEndpoint(value) {
    if (value.length > 320) return false;
    const match = /^(?:[\p{L}\p{N}._-]+|\[[a-f\d:.]+\]):(\d{1,5})$/iu.exec(value);
    return !!match && +match[1] > 0 && +match[1] <= 65535;
}

// The packaged Mihomo sends structured envelopes with plain TCP/UDP messages.
// Parse only its connection grammar. A generic arrow in an error is not an address.
/** @param {string} message */
function connectionLogFields(message) {
    if (!message.startsWith("[TCP] ") && !message.startsWith("[UDP] ")) return [];
    const arrow = message.indexOf(" --> ", 6);
    if (arrow < 0) return [];
    const end = message.indexOf(" ", arrow + 5);
    if (end < 0) return [];
    const remote = message.slice(arrow + 5, end);
    if (!logEndpoint(remote)) return [];
    const detail = message.slice(end + 1);
    if (!["match ", "using ", "doesn't match any rule using ", "error:"].some((prefix) => detail.startsWith(prefix)))
        return [];
    const fields = [
        { key: "rAddr", value: remote },
        { key: "network", value: message.slice(1, 4).toLowerCase() }
    ];
    const local = message.slice(6, arrow).split("(", 1)[0];
    if (logEndpoint(local)) fields.push({ key: "lAddr", value: local });
    const route = detail.indexOf(" using ");
    if (route > 6 && detail.startsWith("match ")) fields.push({ key: "rule", value: detail.slice(6, route) });
    return fields;
}

class ClashCoreProtocol {
    /** @param {{version?:unknown,meta?:unknown,premium?:unknown}} [data] @param {string} [coreType] */
    normalizeCoreVersion(data = {}, coreType = "clash") {
        const version = typeof data.version === "string" ? data.version.trim() : "";
        if (!version) return "Unknown";
        if (coreType === "mihomo" || data.meta === true) return `Mihomo ${version}`;
        if (data.premium === true) return `${version} Premium`;
        return version;
    }

    /** @param {{fields?:unknown,level?:unknown,type?:unknown,message?:unknown,payload?:unknown,time?:unknown}} [entry] */
    normalizeStructuredLog(entry = {}) {
        const rawFields = entry.fields;
        const fields = Array.isArray(rawFields)
            ? rawFields
            : rawFields && typeof rawFields === "object"
              ? Object.entries(rawFields).map(([key, value]) => ({ key, value: String(value) }))
              : [];
        const message = String(entry.message || entry.payload || "");
        const inferred = fields.some((field) => field?.key === "rAddr") ? [] : connectionLogFields(message);
        return {
            level: String(entry.level || entry.type || "info"),
            message,
            time: String(entry.time || ""),
            fields: inferred.length
                ? [...fields, ...inferred.filter((item) => !fields.some((field) => field?.key === item.key))]
                : fields
        };
    }

    /** @param {unknown} line */
    parseCoreLogLine(line) {
        if (typeof line !== "string" || line.trim() === "") return null;
        const legacy = line.match(/^(\S+)\s+(ERR|WRN|INF|DBG|TRC|FTL)\s+(.+)$/);
        if (legacy) {
            return this.normalizeStructuredLog({
                time: legacy[1],
                level: LEVELS[/** @type {keyof typeof LEVELS} */ (legacy[2])],
                payload: legacy[3]
            });
        }

        // Scan once: overlapping escape alternatives in a regex can backtrack
        // exponentially on malformed core output (including remote hostnames).
        const entries = this.#scanLogFields(line);
        if (
            !entries ||
            entries.length < 3 ||
            entries[0].key !== "time" ||
            entries[1].key !== "level" ||
            entries[2].key !== "msg"
        )
            return null;
        const [time, level, message, ...fields] = entries;
        const timeMatch = time.value.match(/T(\d{2}:\d{2}:\d{2})/);
        return this.normalizeStructuredLog({
            time: timeMatch ? timeMatch[1] : time.value,
            level: level.value,
            message: message.value,
            fields
        });
    }

    /** @param {unknown} input */
    normalizeConnectionsSnapshot(input = {}) {
        const snapshot = /** @type {Record<string,unknown>} */ (input);
        const connections = Array.isArray(snapshot.connections) ? snapshot.connections : [];
        return {
            ...snapshot,
            uploadTotal: Number(snapshot.uploadTotal) || 0,
            downloadTotal: Number(snapshot.downloadTotal) || 0,
            connections: connections.map((connection) => ({
                ...connection,
                chains: Array.isArray(connection.chains) ? connection.chains : [],
                metadata: connection.metadata && typeof connection.metadata === "object" ? connection.metadata : {}
            }))
        };
    }

    /** @param {string} line */
    #scanLogFields(line) {
        const fields = [];
        let index = 0;
        const whitespace = (/** @type {string} */ character) => /\s/.test(character);
        while (index < line.length) {
            while (index < line.length && whitespace(line[index])) index++;
            if (index === line.length) break;
            const separator = line.indexOf("=", index);
            if (separator <= index) return null;
            const key = line.slice(index, separator);
            if (/\s/.test(key)) return null;
            index = separator + 1;
            let value = "";
            if (line[index] === '"') {
                index++;
                // Reject a missing terminator before constructing decoded text.
                // The scanner still checks which quotes are actually escaped.
                if (!line.includes('"', index)) return null;
                let closed = false;
                while (index < line.length) {
                    const character = line[index++];
                    if (character === '"') {
                        closed = true;
                        break;
                    }
                    if (character === "\\" && index < line.length) {
                        const next = line[index++];
                        value += next === '"' || next === "\\" ? next : `\\${next}`;
                    } else value += character;
                }
                if (!closed || (index < line.length && !whitespace(line[index]))) return null;
            } else {
                const valueStart = index;
                while (index < line.length && !whitespace(line[index])) index++;
                value = line.slice(valueStart, index);
                if (!value) return null;
            }
            fields.push({ key, value });
        }
        return fields;
    }
}

const policy = new ClashCoreProtocol();

module.exports = {
    ClashCoreProtocol,
    normalizeCoreVersion: policy.normalizeCoreVersion.bind(policy),
    normalizeStructuredLog: policy.normalizeStructuredLog.bind(policy),
    parseCoreLogLine: policy.parseCoreLogLine.bind(policy),
    normalizeConnectionsSnapshot: policy.normalizeConnectionsSnapshot.bind(policy)
};
