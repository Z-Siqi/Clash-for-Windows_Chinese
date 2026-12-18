// @ts-check
"use strict";

const CORE_TYPES = Object.freeze({
    CLASH: "clash",
    MIHOMO: "mihomo"
});
const DEFAULT_CORE_TYPE = CORE_TYPES.MIHOMO;

const TARGETS = Object.freeze({
    "win32:x64": { directory: ["win", "x64"], clash: "clash-win64.exe", mihomo: "mihomo-windows-amd64.exe" },
    "win32:arm64": { directory: ["win", "arm64"], clash: "clash-win-arm64.exe", mihomo: "mihomo-windows-arm64.exe" },
    "darwin:x64": { directory: ["darwin", "x64"], clash: "clash-darwin", mihomo: "mihomo-darwin-amd64" },
    "darwin:arm64": { directory: ["darwin", "arm64"], clash: "clash-darwin", mihomo: "mihomo-darwin-arm64" },
    "linux:x64": { directory: ["linux", "x64"], clash: "clash-linux", mihomo: "mihomo-linux-amd64" },
    "linux:arm64": { directory: ["linux", "arm64"], clash: "clash-linux", mihomo: "mihomo-linux-arm64" }
});

class CoreSelectionPolicy {
    /** @param {unknown} value */
    normalizeCoreType(value) {
        return value === CORE_TYPES.CLASH ? CORE_TYPES.CLASH : DEFAULT_CORE_TYPE;
    }

    /** @param {{path:Pick<typeof import("node:path"),"join">,filesPath:string,platform?:string,arch?:string,coreType?:unknown}} options */
    resolveCoreBinaryPath({ path, filesPath, platform = process.platform, arch = process.arch, coreType }) {
        const target = /** @type {Partial<Record<string,(typeof TARGETS)[keyof typeof TARGETS]>>} */ (TARGETS)[
            `${platform}:${arch}`
        ];
        if (!target) throw new Error(`Unsupported core target: ${platform}/${arch}`);
        const selectedCore = this.normalizeCoreType(coreType);
        return path.join(filesPath, ...target.directory, target[selectedCore]);
    }

    /** @param {unknown} coreType */
    getCoreDisplayName(coreType) {
        return this.normalizeCoreType(coreType) === CORE_TYPES.MIHOMO ? "Mihomo" : "Clash";
    }
}

const policy = new CoreSelectionPolicy();

module.exports = {
    CoreSelectionPolicy,
    CORE_TYPES,
    DEFAULT_CORE_TYPE,
    normalizeCoreType: policy.normalizeCoreType.bind(policy),
    resolveCoreBinaryPath: policy.resolveCoreBinaryPath.bind(policy),
    getCoreDisplayName: policy.getCoreDisplayName.bind(policy)
};
