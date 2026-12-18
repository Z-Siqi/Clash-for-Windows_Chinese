"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { PLATFORM_ASSET_TARGETS } = require("../../../main/src/shared/core/runtime/platform-assets");

function resolveFixtureHost({ platform = process.platform, arch = process.arch, resourcesPath }) {
    const sourceTarget = Object.values(PLATFORM_ASSET_TARGETS).find(
        (target) => target.platform === platform && target.arch === arch
    )?.directory;
    assert.ok(sourceTarget, `unsupported fixture host ${platform}/${arch}`);
    const executable =
        platform === "darwin"
            ? path.join(resourcesPath, "../MacOS/Clash for Windows")
            : path.join(resourcesPath, "..", platform === "linux" ? "cfw" : "Clash for Windows.exe");
    return {
        sourceTarget,
        executable,
        extraNativeFiles: platform === "win32" ? [path.join("win", arch, "wintun.dll")] : []
    };
}

function nativeFixtureFiles({ platform = process.platform, arch = process.arch, resolveCoreBinaryPath, coreTypes }) {
    return [
        path.join("default", "Country.mmdb"),
        ...coreTypes.map((coreType) => resolveCoreBinaryPath({ path, filesPath: ".", platform, arch, coreType })),
        ...resolveFixtureHost({ platform, arch, resourcesPath: "." }).extraNativeFiles
    ];
}

// Dashboard and indicator share the app process, but only the dashboard owns
// the page audit. The indicator shell filename is private and may change.
function fixtureWindowRole(window, resources, getOwnedPreload) {
    let preload;
    try {
        preload = getOwnedPreload ? getOwnedPreload(window) : window.webContents.getLastWebPreferences().preload;
    } catch (_closed) {
        return "other";
    }
    if (typeof preload !== "string" || !resources) return "other";
    const same = (expected) => typeof expected === "string" && path.resolve(preload) === path.resolve(expected);
    if (same(resources.speedIndicatorPreloadPath)) return "indicator";
    return same(resources.preloadPath) ? "dashboard" : "other";
}

// Runs inside real Electron so its fs and module loader exercise actual ASAR resolution.
async function inspectRuntimeResources(applicationRoot) {
    const manifest = JSON.parse(fs.readFileSync(path.join(applicationRoot, "package.json"), "utf8"));
    const mainEntry = path.resolve(applicationRoot, manifest.main || "index.js");
    assert.ok(
        mainEntry.startsWith(`${path.resolve(applicationRoot)}${path.sep}`),
        "manifest entry must remain inside its application"
    );
    const { resolveRuntimePaths } = require(path.join(applicationRoot, "src/main/entry/resolve-runtime-paths"));
    const paths = await resolveRuntimePaths({ fs, path, pathToFileURL, mainDirname: path.dirname(mainEntry) });
    const archived = applicationRoot.endsWith(".asar");
    for (const file of [
        mainEntry,
        paths.dashboardHtmlPath,
        paths.preloadPath,
        paths.speedIndicatorPreloadPath,
        paths.profileWorkerPath,
        paths.scriptWorkerPath
    ]) {
        assert.ok(fs.statSync(file).isFile(), `runtime entry must resolve: ${path.relative(applicationRoot, file)}`);
    }
    const rendererRoot = path.dirname(paths.dashboardHtmlPath);
    for (const relative of [
        "renderer.js",
        "connections-worker.js",
        "styles.css",
        "fonts/MaterialIcons-Regular..woff2",
        "fonts/TwemojiMozilla..ttf",
        "static/imgs/logo.png",
        "../monaco/monaco.js",
        "../monaco/monaco.css",
        "../monaco/editor.worker.js"
    ]) {
        assert.ok(
            fs.statSync(path.resolve(rendererRoot, relative)).isFile(),
            `browser resource must resolve: ${relative}`
        );
    }
    const html = fs.readFileSync(paths.dashboardHtmlPath, "utf8");
    assert.ok(/href=["']?styles\.css(?:["'\s>])/.test(html), "HTML must link the assembled stylesheet");
    assert.ok(
        /href=["']?\.\.\/monaco\/monaco\.css(?:["'\s>])/.test(html),
        "HTML must link the assembled Monaco stylesheet"
    );
    for (const match of fs
        .readFileSync(path.join(rendererRoot, "styles.css"), "utf8")
        .matchAll(/url\(["']?([^)'"\s]+)["']?\)/g)) {
        if (/^(?:data:|https?:)/.test(match[1])) continue;
        assert.ok(fs.statSync(path.resolve(rendererRoot, match[1])).isFile(), `CSS resource must resolve: ${match[1]}`);
    }
    if (archived) {
        assert.equal(paths.generatedRoot, path.join(applicationRoot, "generated"));
        assert.equal(paths.staticRoot, path.join(path.dirname(applicationRoot), "static"));
        assert.equal(fs.existsSync(path.join(applicationRoot, "dist")), false);
        assert.equal(fs.existsSync(path.join(applicationRoot, "src/renderer")), false);
    }
    return {
        mainEntry,
        preloadPath: paths.preloadPath,
        speedIndicatorPreloadPath: paths.speedIndicatorPreloadPath,
        nativeFiles: archived ? path.join(paths.staticRoot, "files") : null,
        report: {
            manifestEntry: manifest.main,
            archived,
            packagedHost: require("electron").app.isPackaged,
            normalResourceResolution: true,
            htmlCssFontsWorkerResolved: true,
            nativeSeed: archived ? "packaged-resources" : "source-platform-assets"
        }
    };
}

module.exports = { inspectRuntimeResources, resolveFixtureHost, nativeFixtureFiles, fixtureWindowRole };
