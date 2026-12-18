// @ts-check
"use strict";

/** @typedef {{yaml:Pick<typeof import("yaml"),"parse">,text?:string,originsText?:string}} CertificateDependencies */
class CertificateExceptions {
    #urls;
    #origins;
    /** @param {CertificateDependencies} options */
    constructor({ yaml, text, originsText }) {
        let values, origins;
        try {
            values = yaml.parse(text ?? "")?.urls;
        } catch {
            /* Invalid settings grant no exceptions. */
        }
        try {
            origins = yaml.parse(originsText ?? "")?.origins;
        } catch {
            /* Origins require a separate explicit grant. */
        }
        this.#urls = new Set(CertificateExceptions.normalize(values));
        this.#origins = new Set(CertificateExceptions.normalize(origins, true));
    }
    /** @param {unknown} values @param {boolean} [originsOnly] */
    static normalize(values, originsOnly = false) {
        if (!Array.isArray(values) || values.length > 128) return [];
        const urls = [];
        for (const value of values) {
            try {
                if (typeof value !== "string" || value.length > 4096) return [];
                const url = new URL(value);
                if (url.protocol !== "https:" || url.username || url.password) return [];
                if (originsOnly && (url.pathname !== "/" || url.search || url.hash || url.hostname.includes("*")))
                    return [];
                urls.push(originsOnly ? url.origin : url.href);
            } catch {
                return [];
            }
        }
        return urls;
    }
    /** @param {string} value @param {Set<string>} urls @param {Set<string>} origins */
    static matches(value, urls, origins) {
        try {
            const url = new URL(value);
            return (
                url.protocol === "https:" &&
                !url.username &&
                !url.password &&
                (urls.has(url.href) || origins.has(url.origin))
            );
        } catch {
            return false;
        }
    }
    /** @param {string} value */
    allows(value) {
        return CertificateExceptions.matches(value, this.#urls, this.#origins);
    }
}
/** @param {unknown} values @param {boolean} [originsOnly] */
function normalizeCertificateExceptions(values, originsOnly) {
    return CertificateExceptions.normalize(values, originsOnly);
}
/** @param {string} value @param {Set<string>} urls @param {Set<string>} origins */
function matchesCertificateException(value, urls, origins) {
    return CertificateExceptions.matches(value, urls, origins);
}
/** @param {CertificateDependencies} options */
function createCertificateExceptionMatcher(options) {
    const exceptions = new CertificateExceptions(options);
    return exceptions.allows.bind(exceptions);
}
module.exports = {
    CertificateExceptions,
    normalizeCertificateExceptions,
    matchesCertificateException,
    createCertificateExceptionMatcher
};
