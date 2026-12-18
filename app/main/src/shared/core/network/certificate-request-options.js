// @ts-check
"use strict";

const https = require("https");

/** @typedef {{url:string,allowsCertificate:(url:string)=>boolean,createAgent?:(options:import("node:https").AgentOptions)=>https.Agent}} CertificateOptions */
/** @typedef {{href?:string,rejectUnauthorized?:boolean,agents?:{https?:{options?:{rejectUnauthorized?:boolean}}}}} RedirectOptions */

/** Owns certificate verification for one request chain, including redirects. */
class CertificateRequestOptions {
    #allowsCertificate;
    /** @param {CertificateOptions} options */
    constructor({ url, allowsCertificate, createAgent = (options) => new https.Agent(options) }) {
        this.#allowsCertificate = allowsCertificate;
        // Never mutate a shared agent: pools must separate verified connections.
        this.httpsAgent = createAgent({ keepAlive: false, rejectUnauthorized: !allowsCertificate(url) });
        // Axios receives this as a standalone callback, including through option spreads.
        this.beforeRedirect = this.beforeRedirect.bind(this);
    }
    /** @param {RedirectOptions} options */
    beforeRedirect(options) {
        const rejectUnauthorized = typeof options.href !== "string" || !this.#allowsCertificate(options.href);
        options.rejectUnauthorized = rejectUnauthorized;
        this.httpsAgent.options.rejectUnauthorized = rejectUnauthorized;
        // Axios can wrap our agent in an environment-proxy tunnel. Restore
        // verification on every unlisted redirect, including on that tunnel.
        const transportAgent = options.agents?.https;
        if (transportAgent?.options) transportAgent.options.rejectUnauthorized = rejectUnauthorized;
    }
}
/** @param {CertificateOptions} options */
function createCertificateRequestOptions(options) {
    return new CertificateRequestOptions(options);
}
module.exports = { CertificateRequestOptions, createCertificateRequestOptions };
