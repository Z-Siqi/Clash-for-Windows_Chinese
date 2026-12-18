// @ts-check
"use strict";

const { compareVersions, releasePage, releasesUrl } = require("../../../shared/core/release/release-info");
const { selectReleaseAsset } = require("../../../shared/core/release/update-policy");
const { IPC_CHANNELS } = require("../../../shared/core/ipc/contracts");

/** @typedef {{version: string, displayVersion: string, log: string, url: string, releasePage: string, isPortable: boolean, reactions: unknown, reactionClick: () => unknown}} UpdateNotice */
/** @param {unknown} value @returns {value is Record<string, unknown>} */
function mapping(value) {
    return !!value && typeof value === "object" && !Array.isArray(value);
}
/**
 * @typedef {object} PublicContentDependencies
 * @property {{read: () => {silentUpgrade: boolean, portable: boolean, adsEnabled: boolean}, update: (notice: UpdateNotice) => void, ads: (feedback: unknown) => void}} state
 * @property {{getVersion: () => Promise<unknown>, getUpdate: () => Promise<unknown>, getAds: () => Promise<unknown>, open: (url: string) => unknown}} remote
 * @property {{platform: string, arch: string}} target
 */

class HomePublicContentController {
    /** @param {PublicContentDependencies} dependencies */
    constructor(dependencies) {
        this.dependencies = dependencies;
        this.closed = false;
        /** @type {Promise<boolean | undefined> | null} */
        this.checking = null;
    }
    check() {
        if (!this.checking)
            this.checking = this.checkOnce().finally(() => {
                this.checking = null;
            });
        return this.checking;
    }
    async checkOnce() {
        const { state, remote, target } = this.dependencies;
        if (this.closed || state.read().silentUpgrade) return;
        const currentVersion = await remote.getVersion();
        if (this.closed || state.read().silentUpgrade) return;
        if (typeof currentVersion !== "string") throw new Error("Application version is unavailable");
        const response = await remote.getUpdate();
        if (this.closed || state.read().silentUpgrade) return;
        if (!mapping(response) || response.status !== 200 || !mapping(response.data)) return false;
        const data = response.data;
        const version = data.tag_name;
        if (typeof version !== "string") return false;
        if (compareVersions(version, currentVersion) <= 0) return true;
        const portable = state.read().portable;
        const assets = Array.isArray(data.assets)
            ? data.assets
                  .filter(mapping)
                  .flatMap((asset) =>
                      typeof asset.name === "string" && typeof asset.browser_download_url === "string"
                          ? [{ name: asset.name, browser_download_url: asset.browser_download_url }]
                          : []
                  )
            : [];
        const manifest = {
            tag_name: version,
            display_version: typeof data.display_version === "string" ? data.display_version : undefined,
            assets
        };
        const asset = selectReleaseAsset(manifest, { ...target, portable });
        const page = releasePage(version);
        state.update({
            version,
            displayVersion: manifest.display_version || version,
            log: String(data.body || ""),
            url: typeof asset?.browser_download_url === "string" ? asset.browser_download_url : releasesUrl,
            releasePage: page,
            isPortable: portable,
            reactions: data.reactions || null,
            reactionClick: () => {
                if (!this.closed) return remote.open(page);
            }
        });
        return true;
    }
    async ads() {
        const { state, remote } = this.dependencies;
        if (this.closed || !state.read().adsEnabled) return;
        const response = await remote.getAds();
        if (this.closed || !state.read().adsEnabled) return;
        if (mapping(response) && response.status === 200 && mapping(response.data) && response.data.feedback)
            state.ads(response.data.feedback);
    }
    dispose() {
        this.closed = true;
    }
}

/** @typedef {{isSilentUpgraded: boolean, portableMode: boolean, settings: {disableLoadingAdsLink?: boolean}, newVersionInfo: Partial<UpdateNotice>}} PublicContentHome */
/**
 * @typedef {object} ContentAdapterDependencies
 * @property {{getUpdate: () => Promise<unknown>, getAds: () => Promise<unknown>}} publicContent
 * @property {{ipcRenderer: Pick<import("../../../shared/core/ipc/contracts").RendererIpc, "invoke">, shell: {openExternal: (url: string) => unknown}}} electron
 * @property {{platform: string, arch: string}} runtimeProcess
 * @property {{put: (key: string, value: unknown) => unknown}} cache
 * @property {{AD_IMAGES: string}} keys
 */
/** @param {PublicContentHome} home @param {ContentAdapterDependencies} dependencies */
function createHomePublicContent(home, { publicContent, electron, runtimeProcess, cache, keys }) {
    return new HomePublicContentController({
        state: {
            read: () => ({
                silentUpgrade: home.isSilentUpgraded,
                portable: home.portableMode,
                adsEnabled: home.settings?.disableLoadingAdsLink === false
            }),
            update: (notice) => {
                home.newVersionInfo = notice;
            },
            ads: (feedback) => {
                cache.put(keys.AD_IMAGES, feedback);
            }
        },
        remote: {
            getVersion: () => electron.ipcRenderer.invoke(IPC_CHANNELS.APP, "getVersion"),
            getUpdate: () => publicContent.getUpdate(),
            getAds: () => publicContent.getAds(),
            open: (url) => electron.shell.openExternal(url)
        },
        target: runtimeProcess
    });
}

module.exports = { HomePublicContentController, createHomePublicContent };
