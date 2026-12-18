// @ts-check
"use strict";

const PLATFORM_ASSET_TARGETS = Object.freeze(
    /** @type {const} */ ({
        "win-x64": { platform: "win32", arch: "x64", directory: "win-x64" },
        "win-arm64": { platform: "win32", arch: "arm64", directory: "win-arm64" },
        "linux-x64": { platform: "linux", arch: "x64", directory: "linux-x64" },
        "linux-arm64": { platform: "linux", arch: "arm64", directory: "linux-arm64" },
        "mac-x64": { platform: "darwin", arch: "x64", directory: "darwin-x64" },
        "mac-arm64": { platform: "darwin", arch: "arm64", directory: "darwin-arm64" }
    })
);

/** @typedef {keyof typeof PLATFORM_ASSET_TARGETS} PlatformAssetTarget */

module.exports = { PLATFORM_ASSET_TARGETS };
