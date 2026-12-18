// @ts-check
"use strict";

const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");
const { updateUrl } = require("../../../shared/core/release/release-info");

/** @typedef {{getMainWindow:()=>{webContents:{mainFrame:unknown}}|null|undefined,axios:Pick<import('axios').AxiosStatic,'get'>,certificateRequestOptions?:(url:string)=>import('axios').AxiosRequestConfig}} PublicContentDependencies */
/** Owns fixed content sources and the bounded number of in-flight reads. */
class PublicContentService {
    #pending = 0;
    /** @param {PublicContentDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
    }
    /** @param {import('../../core/native/authorized-ipc').MainIpcEvent} event @param {unknown} operation @param {unknown} section */
    async execute(event, operation, section) {
        const { getMainWindow, axios, certificateRequestOptions = () => ({}) } = this.dependencies;
        const owner = getMainWindow()?.webContents;
        if (!owner || event.sender !== owner || event.senderFrame !== owner.mainFrame)
            throw new Error("Invalid public content sender");
        let url;
        if (operation === "update") url = updateUrl;
        else if (operation === "ads") url = "https://raw.githubusercontent.com/Fndroid/ads/master/ads_v2.json";
        else if (operation === "snippets" && typeof section === "string" && /^[a-z-]{1,64}$/.test(section))
            url = `https://raw.githubusercontent.com/Fndroid/clash-vscode/master/snippets/${section}.code-snippets`;
        else throw new Error("Unsupported public content");
        if (this.#pending >= 16) throw new Error("Public content requests are busy");
        this.#pending++;
        try {
            const response = await axios.get(url, {
                ...certificateRequestOptions(url),
                timeout: 20000,
                maxRedirects: 0,
                maxContentLength: 2097152,
                responseType: "json",
                validateStatus: () => true
            });
            return { status: response.status, data: response.data };
        } catch {
            throw new Error("Public content request failed");
        } finally {
            this.#pending--;
        }
    }
}
/** @param {PublicContentDependencies & {ipcMain:Pick<import('../../core/native/authorized-ipc').MainIpcTransport,'handle'>}} dependencies */
function registerPublicContentIpc(dependencies) {
    const service = new PublicContentService(dependencies);
    dependencies.ipcMain.handle(IPC_CHANNELS.PUBLIC_CONTENT, (event, operation, section) =>
        service.execute(event, operation, section)
    );
}
module.exports = { registerPublicContentIpc, PublicContentService };
