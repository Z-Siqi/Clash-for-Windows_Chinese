// @ts-check
"use strict";

/** @typedef {Pick<Storage,"getItem"|"setItem">} CacheStorage */
class JsonCache {
    /** @param {CacheStorage} storage */
    constructor(storage) {
        this.storage = storage;
    }
    /** @param {string} key @param {unknown} value */
    put(key, value) {
        this.storage.setItem(key, JSON.stringify(value));
    }
    /** @param {string} key @returns {unknown} */
    get(key) {
        const value = this.storage.getItem(key);
        if (value === "" || value === null) return null;
        try {
            return JSON.parse(value);
        } catch (_error) {
            return undefined;
        }
    }
}

/** @param {CacheStorage} dependencies */
function createJsonCache(dependencies) {
    return new JsonCache(dependencies);
}

module.exports = { JsonCache, createJsonCache };
