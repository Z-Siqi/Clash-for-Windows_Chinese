// @ts-check
"use strict";

const config = Object.freeze(require("./release-config.json"));
const releasesUrl = `https://github.com/${config.repository}/releases`;
const updateUrl = `https://raw.githubusercontent.com/${config.repository}/${config.updateBranch}/update`;

class ReleaseCatalog {
    /** @param {unknown} value */
    versionParts(value) {
        const text = String(value)
            .replace(/^v/, "")
            .replace(/-Opt[.-](\d+)$/, ".$1");
        if (!/^\d+\.\d+\.\d+(?:\.\d+)?$/.test(text)) throw new Error("Invalid release version");
        const parts = text.split(".").map(Number);
        if (parts.some((part) => !Number.isSafeInteger(part))) throw new Error("Invalid release version");
        return parts;
    }

    /** @param {unknown} left @param {unknown} right */
    compareVersions(left, right) {
        const leftParts = this.versionParts(left),
            rightParts = this.versionParts(right);
        for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index++) {
            const difference = (leftParts[index] || 0) - (rightParts[index] || 0);
            if (difference) return Math.sign(difference);
        }
        return 0;
    }

    displayVersion(value = config.displayVersion) {
        // Every published package includes this label; keep it path-safe.
        if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(value))
            throw new Error("Invalid display version");
        return value;
    }

    releasePage(version = config.version) {
        this.versionParts(version);
        return `${releasesUrl}/tag/${encodeURIComponent(version)}`;
    }

    /** @param {string} target @param {string} [version] @param {boolean} [portable] @param {string} [label] */
    assetName(target, version = config.version, portable = false, label = config.displayVersion) {
        this.versionParts(version);
        /** @type {Record<string,string>} */
        const suffixes = {
            "win-x64": portable ? "-win.7z" : ".exe",
            "win-arm64": portable ? "-arm64-win.7z" : ".arm64.exe",
            "mac-x64": portable ? "-mac.7z" : ".dmg",
            "mac-arm64": portable ? "-arm64-mac.7z" : "-arm64.dmg",
            "linux-x64": "-x64-linux.tar.gz",
            "linux-arm64": "-arm64-linux.tar.gz"
        };
        if (!Object.hasOwn(suffixes, target)) throw new Error("Unsupported release target");
        // Keep the published Windows installer name compatible with older releases.
        if (!portable && target.startsWith("win-")) {
            return `Clash.for.Windows.Setup_${this.displayVersion(label)}${target === "win-arm64" ? ".arm64" : ""}.exe`;
        }
        return `Clash.for.Windows-${this.displayVersion(label)}${suffixes[target]}`;
    }

    /** @param {string} target @param {string} [label] */
    debianAssetName(target, label = config.displayVersion) {
        if (!["linux-x64", "linux-arm64"].includes(target)) throw new Error("Unsupported Debian release target");
        return `Clash.for.Windows-${this.displayVersion(label)}-${target}.deb`;
    }

    legacyWindowsAssetName(version = config.version) {
        this.versionParts(version);
        return `Setup_Opt-${version}.exe`;
    }

    /** @param {string|{target:string,format?:string}} entry @param {string} version @param {string} label */
    #publishedAssetName(entry, version, label) {
        const { target, format = "default" } = typeof entry === "string" ? { target: entry } : entry || {};
        if (format === "legacy") {
            if (target !== "win-x64") throw new Error("Unsupported legacy release target");
            return this.legacyWindowsAssetName(version);
        }
        if (format === "deb") return this.debianAssetName(target, label);
        if (!["default", "portable"].includes(format)) throw new Error("Unsupported release format");
        return this.assetName(target, version, format === "portable", label);
    }

    /** @param {string} name @param {string} [version] */
    assetUrl(name, version = config.version) {
        return `${releasesUrl}/download/${encodeURIComponent(version)}/${encodeURIComponent(name)}`;
    }

    /** @param {{version?:string,displayVersion?:string,targets?:Array<string|{target:string,format?:string}>,body?:string}} [options] */
    createUpdateFeed({
        version = config.version,
        displayVersion: label = config.displayVersion,
        targets = config.publishedTargets,
        body = "- **新版本已发布!**"
    } = {}) {
        return {
            html_url: this.releasePage(version),
            tag_name: version,
            display_version: this.displayVersion(label),
            assets: targets.map((target) => {
                const name = this.#publishedAssetName(target, version, label);
                return { name, browser_download_url: this.assetUrl(name, version) };
            }),
            body,
            reactions: {}
        };
    }
}

const policy = new ReleaseCatalog();

module.exports = {
    ReleaseCatalog,
    config,
    releasesUrl,
    updateUrl,
    versionParts: policy.versionParts.bind(policy),
    compareVersions: policy.compareVersions.bind(policy),
    displayVersion: policy.displayVersion.bind(policy),
    releasePage: policy.releasePage.bind(policy),
    assetName: policy.assetName.bind(policy),
    debianAssetName: policy.debianAssetName.bind(policy),
    legacyWindowsAssetName: policy.legacyWindowsAssetName.bind(policy),
    assetUrl: policy.assetUrl.bind(policy),
    createUpdateFeed: policy.createUpdateFeed.bind(policy)
};
