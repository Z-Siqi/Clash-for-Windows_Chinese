// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { DashboardDocumentLifetime } = require("../../core/native/dashboard-document-lifetime");
const {
    normalizeCertificateExceptions,
    matchesCertificateException
} = require("../../../shared/core/network/certificate-exceptions");
/** @typedef {import('../../core/native/authorized-ipc').WebContentsIdentity & import('../../core/native/dashboard-document-lifetime').DocumentOwner} ExceptionOwner */
/** @typedef {{getMainWindow:()=>{webContents:ExceptionOwner}|null|undefined}} UnsafeUrlDependencies */

/** Keeps explicit certificate/HTTP grants scoped to the frame that published them. */
class UnsafeUrlPolicy {
    #dependencies;
    /** @type {Set<string>} */
    #urls = new Set();
    /** @type {Set<string>} */
    #origins = new Set();
    #externalHttp = false;
    /** @type {ExceptionOwner|undefined} */
    #owner;
    /** @type {unknown} */
    #frame;
    /** @type {WeakSet<ExceptionOwner>} */
    #observed = new WeakSet();
    /** @param {UnsafeUrlDependencies} dependencies */
    constructor(dependencies) {
        this.#dependencies = dependencies;
    }
    /** @param {import('../../core/native/authorized-ipc').MainIpcEvent} event @param {unknown} urls @param {unknown} origins @param {unknown} allowExternalHttp */
    update(event, urls, origins, allowExternalHttp) {
        const owner = this.#dependencies.getMainWindow()?.webContents;
        if (!owner || event.sender !== owner || event.senderFrame !== owner.mainFrame) return;
        if (!this.#observed.has(owner)) {
            this.#observed.add(owner);
            new DashboardDocumentLifetime(owner, () => {
                if (this.#owner !== owner) return;
                this.#owner = undefined;
                this.#frame = undefined;
                this.#urls.clear();
                this.#origins.clear();
                this.#externalHttp = false;
            });
        }
        this.#owner = owner;
        this.#frame = owner.mainFrame;
        this.#urls = new Set(normalizeCertificateExceptions(urls));
        this.#origins = new Set(normalizeCertificateExceptions(origins, true));
        this.#externalHttp = allowExternalHttp === true;
    }
    #current() {
        const owner = this.#dependencies.getMainWindow()?.webContents;
        return owner && owner === this.#owner && owner.mainFrame === this.#frame ? owner : undefined;
    }
    allowsExternalHttp() {
        return Boolean(this.#current() && this.#externalHttp);
    }
    /** @param {string} url @param {unknown} webContents */
    allowsCertificate(url, webContents) {
        const owner = this.#current();
        return Boolean(owner && owner === webContents && matchesCertificateException(url, this.#urls, this.#origins));
    }
}
/** @param {UnsafeUrlDependencies & {ipcMain:Pick<import('../../core/native/authorized-ipc').MainIpcTransport,'on'>}} dependencies */
function createUnsafeUrlPolicy(dependencies) {
    const policy = new UnsafeUrlPolicy(dependencies);
    dependencies.ipcMain.on(IPC_CHANNELS.SET_ALLOW_UNSAFE_URLS, (event, urls, origins, allowExternalHttp) =>
        policy.update(event, urls, origins, allowExternalHttp)
    );
    return policy;
}
module.exports = { createUnsafeUrlPolicy, UnsafeUrlPolicy };
