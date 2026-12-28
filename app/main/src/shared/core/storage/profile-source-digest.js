// @ts-check
"use strict";

// Compare a profile body or saved request headers across a pending operation.
// Never log or persist this value, or substitute it for request credentials.
/** @param {string} source */
async function profileSourceDigest(source) {
    const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

module.exports = { profileSourceDigest };
