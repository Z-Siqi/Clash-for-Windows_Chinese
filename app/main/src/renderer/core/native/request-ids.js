// @ts-check
"use strict";

// Clients own their allocator, while IDs remain unique across clients in this realm.
class RequestIds {
    static #last = Date.now() * 1000;
    /** @returns {number} */
    next() {
        return ++RequestIds.#last;
    }
}

module.exports = { RequestIds };
