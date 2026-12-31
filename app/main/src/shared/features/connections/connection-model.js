// @ts-check
"use strict";

/** @typedef {{id:string,start:string,upload:number,download:number,metadata?:{host?:string,destinationIP?:string,[key:string]:unknown},speed:{upload:number,download:number},[key:string]:unknown}} Connection */
/** @typedef {{connections:Connection[],uploadTotal:number,downloadTotal:number}} ConnectionSnapshot */
/** @typedef {{sort?:number,reverse?:boolean,search?:string,top?:number,height?:number,showLabels?:boolean,field?:string,labelTop?:number,labelHeight?:number,revision?:number,detailId?:string}} ConnectionQuery */
/** @typedef {{normalizeSnapshot?:(value:unknown)=>unknown}} ConnectionModelDependencies */

const ROW_HEIGHT = 64;
const LABEL_HEIGHT = 32;
const OVERSCAN = 5;
const MAX_VISIBLE = 100;

/** @param {Connection} connection @param {string} field */
function filterValue(connection, field) {
    if (field === "providerChains" || field === "chains" || field === "rule" || field === "rulePayload")
        return connection[field];
    return connection.metadata && Object.hasOwn(connection.metadata, field) ? connection.metadata[field] : undefined;
}

/** @param {unknown} value */
function label(value) {
    return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

/** @param {number} total @param {number} [top] @param {number} [height] @param {number} [rowHeight] */
function windowRange(total, top = 0, height = 600, rowHeight = ROW_HEIGHT) {
    const visible = Math.min(MAX_VISIBLE, Math.max(1, Math.ceil(height / rowHeight)) + OVERSCAN * 2);
    const start = Math.max(0, Math.min(Math.floor(top / rowHeight) - OVERSCAN, total - visible));
    return { start, end: Math.min(total, start + visible), offset: start * rowHeight, height: total * rowHeight };
}

/** @param {unknown} value @returns {string} */
function flattenValues(value) {
    if (!value || typeof value !== "object") return String(value ?? "");
    return Object.values(value).map(flattenValues).join("\n");
}

/** @param {object} record @param {RegExp} regex @returns {boolean} */
function matchesField(record, regex) {
    for (const value of Object.values(record)) {
        if (value && typeof value === "object" ? matchesField(value, regex) : regex.test(String(value ?? "")))
            return true;
    }
    return false;
}

class ConnectionModel {
    #normalizeSnapshot;
    /** @type {ConnectionSnapshot} */
    #data;
    #byId;
    /** @type {number|undefined} */
    #sampledAt;
    /** @type {Connection[]} */
    #ordered;
    /** @type {string|undefined} */
    #orderKey;
    /** @type {unknown[]} */
    #labels;
    /** @type {string|undefined} */
    #labelKey;
    /** @type {string[]} */
    #closing;
    #closeOffset;
    #timestamps;

    /** @param {ConnectionModelDependencies} [dependencies] */
    constructor({ normalizeSnapshot = (value) => /** @type {ConnectionSnapshot} */ (value) } = {}) {
        this.#normalizeSnapshot = normalizeSnapshot;
        /** @type {ConnectionSnapshot} */
        this.#data = { connections: [], uploadTotal: 0, downloadTotal: 0 };
        /** @type {Map<string,Connection>} */
        this.#byId = new Map();
        this.#sampledAt = undefined;
        /** @type {Connection[]} */
        this.#ordered = [];
        this.#orderKey = undefined;
        this.#labels = [];
        this.#labelKey = undefined;
        /** @type {string[]} */
        this.#closing = [];
        this.#closeOffset = 0;
        /** @type {WeakMap<Connection,number>} */
        this.#timestamps = new WeakMap();
    }
    /** @param {unknown} payload @param {number} [now] */
    ingest(payload, now = Date.now()) {
        // The controller supplies a connection snapshot. Speeds are populated below.
        const snapshot = /** @type {ConnectionSnapshot} */ (
            this.#normalizeSnapshot(typeof payload === "string" ? JSON.parse(payload) : payload)
        );
        const previous = this.#byId;
        const elapsed = this.#sampledAt === undefined ? 1 : Math.max(0.001, (now - this.#sampledAt) / 1000);
        this.#byId = new Map();
        for (const connection of snapshot.connections || []) {
            const last = previous.get(connection.id);
            connection.speed = {
                upload: last ? Math.max(0, (connection.upload - last.upload) / elapsed) : 0,
                download: last ? Math.max(0, (connection.download - last.download) / elapsed) : 0
            };
            this.#timestamps.set(connection, Date.parse(connection.start) || 0);
            this.#byId.set(connection.id, connection);
        }
        this.#data = snapshot;
        this.#sampledAt = now;
        this.#orderKey = this.#labelKey = undefined;
    }
    /** @param {ConnectionQuery} query */
    select(query) {
        const search = query.search || "";
        const key = JSON.stringify([query.sort, query.reverse, search]);
        if (key === this.#orderKey) return this.#ordered;
        const exact = /^(.+?)=(.+)$/.exec(search);
        /** @type {RegExp|null|undefined} */
        let regex;
        try {
            regex = search && !exact ? new RegExp(search, "i") : null;
        } catch (_invalidRegex) {
            /* An invalid pattern leaves all connections visible. */
        }
        // Common host and IP patterns cannot span the newline between fields
        // (even "." excludes newlines). Avoid building that string for every row.
        const singleField = typeof search === "string" && /^[\w.: /-]+$/.test(search);
        this.#ordered = (this.#data.connections || []).filter((connection) => {
            if (exact) {
                const value = filterValue(connection, exact[1]);
                return Array.isArray(value)
                    ? value.some((item) => label(item) === exact[2])
                    : label(value) === exact[2];
            }
            if (!regex) return true;
            return singleField ? matchesField(connection, regex) : regex.test(flattenValues(connection));
        });
        /** @param {Connection} connection */
        const destination = (connection) =>
            connection.metadata?.host ||
            label(connection.metadata?.sniffHost) ||
            connection.metadata?.destinationIP ||
            "";
        // Worker queries are messages, not trusted property names. Literal cases
        // prevent inherited array methods (for example "sort") being invoked.
        /** @type {(left:Connection,right:Connection)=>number} */
        let compare;
        switch (query.sort) {
            case 0:
                compare = (left, right) => right.speed.upload - left.speed.upload;
                break;
            case 1:
                compare = (left, right) => right.speed.download - left.speed.download;
                break;
            case 2:
                compare = (left, right) => right.upload - left.upload;
                break;
            case 3:
                compare = (left, right) => right.download - left.download;
                break;
            case 5:
                compare = (left, right) => destination(right).localeCompare(destination(left));
                break;
            default:
                compare = (left, right) => (this.#timestamps.get(left) || 0) - (this.#timestamps.get(right) || 0);
        }
        this.#ordered.sort(compare);
        if (query.reverse) this.#ordered.reverse();
        this.#orderKey = key;
        return this.#ordered;
    }
    /** @param {ConnectionQuery} [query] */
    view(query = {}) {
        const matches = this.select(query);
        const range = windowRange(matches.length, query.top, query.height);
        let labelRange = windowRange(0, 0, 0, LABEL_HEIGHT);
        if (query.showLabels) {
            if (this.#labelKey !== query.field) {
                const labels = new Set();
                for (const connection of this.#data.connections || []) {
                    const value = filterValue(connection, query.field || "");
                    if (Array.isArray(value)) {
                        for (const item of value) labels.add(label(item));
                    } else labels.add(label(value));
                }
                this.#labels = [...labels].filter(Boolean).sort();
                this.#labelKey = query.field;
            }
            labelRange = windowRange(this.#labels.length, query.labelTop, query.labelHeight, LABEL_HEIGHT);
        }
        return {
            revision: query.revision,
            uploadTotal: this.#data.uploadTotal,
            downloadTotal: this.#data.downloadTotal,
            total: (this.#data.connections || []).length,
            count: matches.length,
            range,
            rows: matches.slice(range.start, range.end),
            detail: this.#byId.get(query.detailId || "") || null,
            labelRange,
            labels: query.showLabels ? this.#labels.slice(labelRange.start, labelRange.end) : []
        };
    }
    /** @param {ConnectionQuery} query */
    beginClose(query) {
        this.#closing = this.select(query).map((connection) => connection.id);
        this.#closeOffset = 0;
    }
    closeBatch() {
        const batch = this.#closing.slice(this.#closeOffset, this.#closeOffset + 16);
        this.#closeOffset += batch.length;
        if (this.#closeOffset >= this.#closing.length) {
            this.#closing = [];
            this.#closeOffset = 0;
        }
        return batch;
    }
}

/** @param {ConnectionModelDependencies} [dependencies] */
function createConnectionModel(dependencies) {
    return new ConnectionModel(dependencies);
}

module.exports = { ConnectionModel, createConnectionModel, windowRange, ROW_HEIGHT, LABEL_HEIGHT, MAX_VISIBLE };
