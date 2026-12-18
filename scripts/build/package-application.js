"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const release = require("../../app/main/src/shared/core/release/release-info");
const { config: releaseConfig } = release;
const { synchronizeRelease } = require("./sync-release");
const { prepareMihomo } = require("./mihomo-dependency");
const { prepareNativeAssets } = require("./native-assets");
const { prepareRuntimeDependencies, verifyPackagedRuntime } = require("./runtime-dependencies");
const { PLATFORM_ASSET_TARGETS } = require("../../app/main/src/shared/core/runtime/platform-assets");

const repositoryRoot = path.resolve(__dirname, "../..");
const applicationRoot = path.join(repositoryRoot, "app");
const sourceRoot = path.join(applicationRoot, "main");
const buildRoot = path.resolve(process.env.CFW_BUILD_ROOT || path.join(applicationRoot, "build"));
const monacoRoot = path.join(buildRoot, "generated", "monaco");
const rendererRoot = path.join(buildRoot, "generated", "renderer");
const linuxDesktopId = releaseConfig.applicationId;

const targets = Object.freeze({
    "win-x64": {
        ...PLATFORM_ASSET_TARGETS["win-x64"],
        productName: "Clash for Windows",
        staticRoot: PLATFORM_ASSET_TARGETS["win-x64"].directory
    },
    "win-arm64": {
        ...PLATFORM_ASSET_TARGETS["win-arm64"],
        productName: "Clash for Windows",
        staticRoot: PLATFORM_ASSET_TARGETS["win-arm64"].directory
    },
    "linux-x64": {
        ...PLATFORM_ASSET_TARGETS["linux-x64"],
        productName: "cfw",
        desktopId: linuxDesktopId,
        staticRoot: PLATFORM_ASSET_TARGETS["linux-x64"].directory,
        requiredFiles: ["files/linux/x64/service/core-hashes.json"],
        executableFiles: [
            "files/linux/x64/clash-linux",
            "files/linux/x64/mihomo-linux-amd64",
            "files/linux/x64/service/clash-core-service"
        ]
    },
    "linux-arm64": {
        ...PLATFORM_ASSET_TARGETS["linux-arm64"],
        productName: "cfw",
        desktopId: linuxDesktopId,
        staticRoot: PLATFORM_ASSET_TARGETS["linux-arm64"].directory,
        requiredFiles: ["files/linux/arm64/service/core-hashes.json"],
        executableFiles: [
            "files/linux/arm64/clash-linux",
            "files/linux/arm64/mihomo-linux-arm64",
            "files/linux/arm64/service/clash-core-service"
        ]
    },
    "mac-x64": {
        ...PLATFORM_ASSET_TARGETS["mac-x64"],
        hostPlatform: "darwin",
        productName: "Clash for Windows",
        staticRoot: PLATFORM_ASSET_TARGETS["mac-x64"].directory,
        requiredFiles: ["files/default/Country.mmdb", "files/darwin/x64/service/core-hashes.json"],
        executableFiles: [
            "files/darwin/x64/clash-darwin",
            "files/darwin/x64/mihomo-darwin-amd64",
            "files/darwin/x64/sysproxy",
            "files/darwin/x64/service/clash-core-service"
        ]
    },
    "mac-arm64": {
        ...PLATFORM_ASSET_TARGETS["mac-arm64"],
        hostPlatform: "darwin",
        productName: "Clash for Windows",
        staticRoot: PLATFORM_ASSET_TARGETS["mac-arm64"].directory,
        requiredFiles: ["files/default/Country.mmdb", "files/darwin/arm64/service/core-hashes.json"],
        executableFiles: [
            "files/darwin/arm64/clash-darwin",
            "files/darwin/arm64/mihomo-darwin-arm64",
            "files/darwin/arm64/sysproxy",
            "files/darwin/arm64/service/clash-core-service"
        ]
    }
});

function fail(message) {
    console.error(message);
    process.exitCode = 1;
}

function assertPackagingNodeVersion(nodeVersion = process.versions.node) {
    const [major = 0, minor = 0] = String(nodeVersion).split(".").map(Number);
    if (major > 22 || (major === 22 && minor >= 12)) return;
    throw new Error(
        `Electron packaging requires Node.js 22.12 or newer (found ${nodeVersion}); ` +
            "the test suite remains supported on Node.js 18+."
    );
}

function requireDirectory(directory, label) {
    if (!fs.statSync(directory, { throwIfNoEntry: false })?.isDirectory()) {
        throw new Error(`${label} directory does not exist: ${directory}`);
    }
}

function requireFiles(directory, relativeFiles, label) {
    const missing = relativeFiles.filter(
        (relative) =>
            !fs
                .statSync(path.join(directory, relative), {
                    throwIfNoEntry: false
                })
                ?.isFile()
    );
    if (missing.length > 0) {
        throw new Error(`${label} is incomplete; missing:\n${missing.map((file) => `- ${file}`).join("\n")}`);
    }
}

function createBuildId(now = new Date()) {
    const timestamp = now
        .toISOString()
        .replace(/[-:]/g, "")
        .replace(/\.\d{3}Z$/, "Z");
    return `${timestamp}-${process.pid}`;
}

function buildMonaco() {
    const result = spawnSync(process.execPath, [path.join(__dirname, "build-monaco.js"), "--force"], {
        cwd: repositoryRoot,
        stdio: "inherit",
        windowsHide: true
    });
    if (result.status !== 0) throw new Error("Failed to build Monaco assets");
    const renderer = spawnSync(process.execPath, [path.join(__dirname, "build-renderer.js"), "--force"], {
        cwd: repositoryRoot,
        stdio: "inherit",
        windowsHide: true
    });
    if (renderer.status !== 0) throw new Error("Failed to build browser renderer");
}

function resolvePackagedResourcesRoot(outputPath, target) {
    if (target.platform !== "darwin") return path.join(outputPath, "resources");
    const appBundles = fs.readdirSync(outputPath).filter((name) => name.endsWith(".app"));
    if (appBundles.length !== 1) {
        throw new Error(`Expected one app bundle, received ${appBundles.length}`);
    }
    return path.join(outputPath, appBundles[0], "Contents", "Resources");
}

function resolveApplicationIcon(target) {
    if (target.platform === "darwin") return path.join(applicationRoot, "icon.icns");
    if (target.platform === "linux") {
        return path.join(sourceRoot, "static", "imgs", "icon_512.png");
    }
    return path.join(applicationRoot, "logo.ico");
}

function preparePackagedSource(
    buildPath,
    target,
    { monacoDirectory = monacoRoot, rendererDirectory = rendererRoot } = {}
) {
    if (path.resolve(buildPath) === path.resolve(sourceRoot)) {
        throw new Error("Package assembly requires a copied staging directory, not authored source");
    }
    requireFiles(
        rendererDirectory,
        [
            "index.html",
            "styles.css",
            "renderer.js",
            "connections-worker.js",
            "manifest.json",
            "fonts/MaterialIcons-Regular..woff2",
            "fonts/TwemojiMozilla..ttf"
        ],
        "Generated renderer assets"
    );
    requireFiles(
        monacoDirectory,
        ["monaco.js", "monaco.css", "editor.worker.js", "manifest.json"],
        "Generated Monaco assets"
    );

    // Browser-bundled sources and externalized static assets do not belong duplicated inside app.asar.
    for (const unbundledRelative of [
        path.join("src", "renderer"),
        path.join("src", "workers", "browser"),
        "dist",
        "resources",
        "static"
    ]) {
        fs.rmSync(path.join(buildPath, unbundledRelative), { recursive: true, force: true });
    }

    const packagedGenerated = path.join(buildPath, "generated");
    fs.mkdirSync(packagedGenerated, { recursive: true });
    fs.cpSync(monacoDirectory, path.join(packagedGenerated, "monaco"), { recursive: true });
    fs.cpSync(rendererDirectory, path.join(packagedGenerated, "renderer"), { recursive: true });

    if (target.platform !== "linux") return;
    const manifestPath = path.join(buildPath, "package.json");
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    // Electron uses this identity to match Wayland/X11 windows to the installed desktop entry.
    manifest.desktopName = `${target.desktopId}.desktop`;
    fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 4)}\n`);
}

function writeLinuxDesktopInstaller(outputPath, target) {
    if (target.platform !== "linux") return null;
    for (const name of ["launch-cfw.sh", "install-desktop-entry.sh", "uninstall-desktop-entry.sh"]) {
        const template = fs.readFileSync(path.join(applicationRoot, "linux", name), "utf8").replace(/\r\n/g, "\n");
        const destination = path.join(outputPath, name);
        fs.writeFileSync(destination, template.replaceAll("@CFW_DESKTOP_ID@", target.desktopId), { mode: 0o755 });
        fs.chmodSync(destination, 0o755);
    }
    return path.join(outputPath, "install-desktop-entry.sh");
}

function resolvePackagingTarget(targetName, hostPlatform = process.platform) {
    const target = Object.hasOwn(targets, targetName) ? targets[targetName] : undefined;
    if (!target) {
        throw new Error(`Expected one target: ${Object.keys(targets).join(", ")}`);
    }
    if (target.hostPlatform && hostPlatform !== target.hostPlatform) {
        throw new Error(`${targetName} must be packaged on a ${target.hostPlatform} host`);
    }
    return target;
}

async function main() {
    assertPackagingNodeVersion();
    synchronizeRelease(repositoryRoot, release, true);
    const targetName = process.argv[2];
    const target = resolvePackagingTarget(targetName);

    prepareRuntimeDependencies();
    await prepareNativeAssets({ selectedTargets: [targetName] });
    await prepareMihomo({ targetNames: [targetName] });

    const staticRoot = path.join(applicationRoot, "build/native", target.staticRoot, "static");
    const targetRoot = path.join(buildRoot, "packages", targetName);
    const invocationRoot = path.join(targetRoot, createBuildId());
    const icon = resolveApplicationIcon(target);

    requireDirectory(sourceRoot, "Application source");
    requireDirectory(staticRoot, "Target static assets");
    requireFiles(applicationRoot, [path.relative(applicationRoot, icon)], "Application icon");
    requireFiles(
        staticRoot,
        [...(target.requiredFiles || []), ...(target.executableFiles || [])],
        "Target static assets"
    );
    buildMonaco();
    requireDirectory(monacoRoot, "Generated Monaco assets");
    requireDirectory(rendererRoot, "Generated renderer assets");
    fs.mkdirSync(invocationRoot, { recursive: true });

    const { packager } = await import("@electron/packager");
    const packagerOptions = {
        dir: sourceRoot,
        name: target.productName,
        platform: target.platform,
        arch: target.arch,
        electronVersion: releaseConfig.electronVersion,
        download: process.env.CFW_ELECTRON_CACHE ? { cacheRoot: process.env.CFW_ELECTRON_CACHE } : undefined,
        appVersion: releaseConfig.version,
        appBundleId: releaseConfig.applicationId,
        appCategoryType: "public.app-category.utilities",
        out: invocationRoot,
        tmpdir: path.join(buildRoot, "temp"),
        prune: true,
        asar: true,
        overwrite: false,
        afterCopy: [({ buildPath }) => preparePackagedSource(buildPath, target)],
        afterPrune: [({ buildPath }) => verifyPackagedRuntime(path.join(buildPath, "node_modules"))]
    };
    // Electron Packager cannot embed Linux icons; the BrowserWindow PNG and
    // generated desktop integration below own the Linux dock/application icon.
    if (target.platform !== "linux") packagerOptions.icon = icon;
    if (target.platform === "darwin" && process.env.CFW_CODESIGN_IDENTITY) {
        packagerOptions.osxSign = {
            identity: process.env.CFW_CODESIGN_IDENTITY,
            continueOnError: false
        };
    }
    const outputPaths = await packager(packagerOptions);
    if (outputPaths.length !== 1) {
        throw new Error(`Expected one packaged application, received ${outputPaths.length}`);
    }

    const outputPath = outputPaths[0];
    const packagedStaticRoot = path.join(resolvePackagedResourcesRoot(outputPath, target), "static");
    fs.cpSync(path.join(sourceRoot, "static"), packagedStaticRoot, { recursive: true });
    fs.cpSync(staticRoot, packagedStaticRoot, { recursive: true });
    for (const relative of target.executableFiles || []) {
        fs.chmodSync(path.join(packagedStaticRoot, relative), 0o755);
    }
    const desktopInstaller = writeLinuxDesktopInstaller(outputPath, target);
    const latest = {
        target: targetName,
        createdAt: new Date().toISOString(),
        outputPath: path.relative(applicationRoot, outputPath).replace(/\\/g, "/")
    };
    fs.writeFileSync(path.join(targetRoot, "latest.json"), `${JSON.stringify(latest, null, 2)}\n`);
    console.log(`Packaged ${targetName}: ${outputPath}`);
    if (desktopInstaller) {
        console.log(`Linux desktop integration: sh "${desktopInstaller}"`);
    }
}

if (require.main === module) main().catch((error) => fail(error.stack || error.message));

module.exports = {
    resolvePackagingTarget,
    assertPackagingNodeVersion,
    preparePackagedSource,
    resolveApplicationIcon,
    resolvePackagedResourcesRoot,
    writeLinuxDesktopInstaller
};
