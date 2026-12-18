"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const { execFile } = require("node:child_process");
const { promisify } = require("node:util");
const { pipeline } = require("node:stream/promises");
const { downloadFile } = require("./mihomo-download");
const { PLATFORM_ASSET_TARGETS } = require("../../app/main/src/shared/core/runtime/platform-assets");

const execute = promisify(execFile);
const repositoryRoot = path.resolve(__dirname, "../..");
const manifestPath = "app/main/resources/native-assets-manifest.json";
const targetNames = new Set(Object.keys(PLATFORM_ASSET_TARGETS));
const tapRoot = "app/build/native/common/win/tun2socks/";
const tapFiles = new Set(["OemVista.inf", "tap0901.cat", "tap0901.sys"]);
const tapArchiveUrl = "https://github.com/OpenVPN/tap-windows6/releases/download/9.27.0/dist.win10.zip";
const legacyRevision = "c81e0c4f6d2ac2bf6c3dd9e1073f6942f1c44101";

// The archived tree is immutable. A manifest can select one of these public
// files, but cannot supply arbitrary data for a network request.
function legacyFiles() {
    const files = ["darwin-arm64/static/files/default/Country.mmdb"];
    for (const arch of ["arm64", "x64"]) {
        for (const os of ["darwin", "linux"]) {
            const root = `${os}-${arch}/static/files/${os}/${arch}/`;
            files.push(root + "clash-" + os, root + "service/clash-core-service");
            if (os === "darwin") files.push(root + "sysproxy");
        }
        const win = arch === "arm64" ? "win32-arm64" : "win_x64";
        const root = `${win}/static/files/win/${arch}/`;
        files.push(root + (arch === "arm64" ? "clash-win-arm64.exe" : "clash-win64.exe"));
        for (const name of ["go-tun2socks.exe", "service/clash-core-service.exe", "service/service.exe", "wintun.dll"])
            files.push(root + name);
    }
    files.push(
        "win32-arm64/static/files/win/common/EnableLoopback.exe",
        "win32-arm64/static/files/win/common/sysproxy.exe"
    );
    return files.map((file) => "app/clash_core/" + file);
}
const legacyMembers = legacyFiles();

function legacySource(sourcePath) {
    const member = legacyMembers.find((item) => item === sourcePath);
    if (!member) throw Error("Invalid native asset source");
    return `https://raw.githubusercontent.com/Z-Siqi/Clash-for-Windows_Chinese/${legacyRevision}/${member}`;
}

function validSource(asset, archive) {
    if (asset.tapEntry === undefined) return legacySource(asset.sourcePath) && /^[a-f0-9]{40}$/.test(asset.gitBlob);
    const name = path.posix.basename(asset.path);
    return (
        archive?.url === tapArchiveUrl &&
        archive.size === 189720 &&
        /^[a-f0-9]{64}$/.test(archive.sha256) &&
        tapFiles.has(name) &&
        asset.path === tapRoot + "tap-9.27.0/" + name &&
        asset.tapEntry === "dist.win10/amd64/" + name &&
        asset.size <= 1024 * 1024 &&
        asset.targets?.length === 1 &&
        asset.targets[0] === "win-x64"
    );
}

async function extractTapFile(archive, asset, candidate, stage, download) {
    const file = path.join(stage, "tap.zip");
    if (!fs.existsSync(file)) await download(tapArchiveUrl, file, { maximum: archive.size, timeout: 90000 });
    if (!(await verifiedFile(file, { ...archive, path: "tap.zip" }))) throw Error("Missing TAP archive");
    const zip = await require("yauzl").openPromise(file, { autoClose: false, strictFileNames: true });
    try {
        let match;
        for await (const entry of zip.eachEntry()) {
            if (entry.fileName !== asset.tapEntry) continue;
            const type = (entry.externalFileAttributes >>> 16) & 0xf000;
            if (match || (type && type !== 0x8000) || entry.uncompressedSize !== asset.size)
                throw Error("Invalid TAP archive member");
            match = entry;
        }
        if (!match) throw Error("Missing TAP archive member");
        await pipeline(await zip.openReadStreamPromise(match), fs.createWriteStream(candidate, { flags: "wx" }));
    } finally {
        zip.close();
    }
}

function relativeFile(value) {
    return (
        typeof value === "string" &&
        !value.includes("\\") &&
        !path.posix.isAbsolute(value) &&
        value.split("/").every((part) => part && part !== "." && part !== ".." && !part.includes(":"))
    );
}

function readNativeManifest(root = repositoryRoot) {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, manifestPath), "utf8"));
    return validateManifest(manifest);
}

function validateManifest(manifest) {
    if (
        manifest.version !== 2 ||
        manifest.project !== "Z-Siqi/Clash-for-Windows_Chinese" ||
        manifest.revision !== legacyRevision ||
        !Array.isArray(manifest.assets) ||
        !manifest.assets.length
    )
        throw Error("Invalid native asset manifest");
    const outputs = new Set();
    for (const asset of manifest.assets) {
        if (
            !relativeFile(asset.path) ||
            !asset.path.startsWith("app/build/native/") ||
            !validSource(asset, manifest.tapArchive) ||
            !Array.isArray(asset.targets) ||
            !asset.targets.length ||
            asset.targets.some((name) => !targetNames.has(name)) ||
            new Set(asset.targets).size !== asset.targets.length ||
            !/^[a-f0-9]{64}$/.test(asset.sha256) ||
            !Number.isSafeInteger(asset.size) ||
            asset.size < 1 ||
            asset.size > 64 * 1024 * 1024 ||
            !["0644", "0755"].includes(asset.mode) ||
            outputs.has(asset.path)
        )
            throw Error("Invalid native asset entry");
        outputs.add(asset.path);
    }
    return manifest;
}

// Reject symlinks in owned output paths, including ancestors. Restoration must
// never follow an existing checkout path out to a user's unrelated file.
function ownedPath(root, relative) {
    const base = path.resolve(root);
    let current = base;
    if (fs.lstatSync(base, { throwIfNoEntry: false })?.isSymbolicLink()) throw Error("Native asset root is a symlink");
    for (const part of relative.split("/")) {
        current = path.join(current, part);
        if (fs.lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink())
            throw Error("Native asset path is a symlink");
    }
    return current;
}

function sameFileIdentity(before, opened, platform = process.platform) {
    // Node 18/22 on Windows can report lstat.dev=0 while fstat reports the
    // volume serial. Inodes still agree; a nonzero device mismatch is rejected.
    return before.ino === opened.ino && (before.dev === opened.dev || (platform === "win32" && before.dev === 0n));
}

async function verifiedFile(filename, asset, { ownedOutput = false, applyMode = false } = {}) {
    let descriptor;
    try {
        descriptor = fs.openSync(
            filename,
            fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0)
        );
    } catch (error) {
        if (error.code === "ENOENT") return false;
        throw error;
    }
    try {
        const opened = fs.fstatSync(descriptor, { bigint: true });
        const stat = fs.lstatSync(filename, { bigint: true });
        if (!opened.isFile() || opened.size !== BigInt(asset.size) || (ownedOutput && opened.nlink !== 1n))
            throw Error(`Refusing to replace unknown native asset: ${asset.path}`);
        if (!stat.isFile() || !sameFileIdentity(stat, opened))
            throw Error("Native asset identity changed during verification");
        const hash = crypto.createHash("sha256");
        for await (const chunk of fs.createReadStream(filename, { fd: descriptor, autoClose: false }))
            hash.update(chunk);
        if (hash.digest("hex") !== asset.sha256) throw Error(`Refusing to replace unknown native asset: ${asset.path}`);
        if (applyMode && process.platform !== "win32") fs.fchmodSync(descriptor, Number.parseInt(asset.mode, 8));
    } finally {
        fs.closeSync(descriptor);
    }
    return true;
}

async function readGitBlob(asset, root) {
    try {
        const result = await execute("git", ["cat-file", "blob", asset.gitBlob], {
            cwd: root,
            encoding: "buffer",
            maxBuffer: asset.size + 1,
            windowsHide: true
        });
        return result.stdout;
    } catch (_missingObject) {
        // Shallow checkouts and source archives use the verified cache or pinned
        // public URL. Full Git history is an optional offline seed only.
        return undefined;
    }
}

async function prepareNativeAssets({
    root = repositoryRoot,
    manifest = readNativeManifest(root),
    cacheRoot = process.env.CFW_NATIVE_ASSET_CACHE || path.join(root, "app/build/dependencies/native-assets"),
    offline = (process.env.CFW_NATIVE_ASSET_OFFLINE || process.env.CFW_MIHOMO_OFFLINE) === "1",
    selectedTargets = [...targetNames],
    download = downloadFile,
    gitBlob = readGitBlob
} = {}) {
    validateManifest(manifest);
    if (selectedTargets.some((name) => !targetNames.has(name))) throw Error("Unknown native asset target");
    const assets = manifest.assets.filter((asset) => asset.targets.some((name) => selectedTargets.includes(name)));
    fs.mkdirSync(cacheRoot, { recursive: true });
    const cache = path.resolve(cacheRoot);
    const outputs = new Map();
    // Preflight every existing destination before writing any new file.
    for (const asset of assets) {
        const output = ownedPath(root, asset.path);
        outputs.set(asset.path, { filename: output, exists: await verifiedFile(output, asset, { ownedOutput: true }) });
        await verifiedFile(ownedPath(cache, asset.sha256), asset);
    }
    const stage = fs.mkdtempSync(path.join(cache, "stage-"));
    try {
        for (const asset of assets) {
            const cached = ownedPath(cache, asset.sha256);
            const output = outputs.get(asset.path);
            if (!(await verifiedFile(cached, asset))) {
                const candidate = path.join(stage, asset.sha256);
                if (output.exists) fs.copyFileSync(output.filename, candidate, fs.constants.COPYFILE_EXCL);
                else if (asset.tapEntry) {
                    if (offline) throw Error(`Native asset unavailable offline: ${asset.path}`);
                    await extractTapFile(manifest.tapArchive, asset, candidate, stage, download);
                } else {
                    const bytes = await gitBlob(asset, root);
                    if (bytes) fs.writeFileSync(candidate, bytes, { flag: "wx" });
                    else {
                        if (offline) throw Error(`Native asset unavailable offline: ${asset.path}`);
                        const source = legacySource(asset.sourcePath);
                        await download(source, candidate, { maximum: asset.size, timeout: 90000 });
                    }
                }
                await verifiedFile(candidate, asset);
                try {
                    fs.linkSync(candidate, cached);
                } catch (error) {
                    if (error.code !== "EEXIST") throw error;
                    await verifiedFile(cached, asset);
                }
            }
            if (!output.exists) {
                fs.mkdirSync(path.dirname(output.filename), { recursive: true });
                // Recheck ancestors immediately before publishing; never replace
                // an unknown destination, even if it appeared during retrieval.
                ownedPath(root, asset.path);
                try {
                    fs.copyFileSync(cached, output.filename, fs.constants.COPYFILE_EXCL);
                } catch (error) {
                    if (error.code !== "EEXIST") throw error;
                    await verifiedFile(output.filename, asset, { ownedOutput: true });
                }
            }
            await verifiedFile(output.filename, asset, { ownedOutput: true, applyMode: true });
        }
    } finally {
        fs.rmSync(stage, { recursive: true, force: true });
    }
    const assembled = assembleCommonAssets(root, selectedTargets, assets);
    return { files: assets.length, digests: new Set(assets.map((asset) => asset.sha256)).size, assembled };
}

function commonFiles(root, relative) {
    const directory = ownedPath(root, relative);
    if (!fs.existsSync(directory)) return [];
    return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
        const file = `${relative}/${entry.name}`;
        if (entry.isDirectory()) return commonFiles(root, file);
        if (!entry.isFile()) throw Error("Common assets must be regular files");
        return [file];
    });
}

// Source resources never receive restored dependencies. Only pinned common
// files selected for this target are copied out of the build tree.
function assemblyInputs(root, name, assets) {
    const target = PLATFORM_ASSET_TARGETS[name];
    const windows = target.platform === "win32";
    const platform = windows ? "win" : target.platform;
    const sources = [];
    function directory(folder, destination, allowed) {
        const base = `app/main/resources/${folder}`;
        for (const source of commonFiles(root, base)) {
            const member = source.slice(base.length + 1);
            if (!allowed.test(member)) throw Error(`Unexpected native resource: ${source}`);
            sources.push([source, `${destination}/${member}`]);
        }
    }
    directory(
        `targets/${target.directory}`,
        `files/${platform}/${target.arch}`,
        /^(?:service\/core-hashes\.json|[^/]+\.sign)$/
    );
    if (windows) {
        directory("common/win", "files/win/common", /\.(?:ps1|bat|cmd|xml|yml)$/);
        directory("windows/imgs", "imgs", /\.(?:ico|png)$/);
    }
    for (const notice of ["MIHOMO_NOTICE.txt", ...(windows ? ["TAP_FORWARDER_NOTICE.txt"] : [])]) {
        const source = "app/main/resources/notices/" + notice;
        if (fs.existsSync(ownedPath(root, source))) sources.push([source, "files/" + notice]);
    }
    for (const asset of assets) {
        if (!asset.targets.includes(name) || !asset.path.startsWith("app/build/native/common/")) continue;
        const member = asset.path.slice("app/build/native/common/".length).replace(/^win\//, "win/common/");
        sources.push([asset.path, "files/" + member]);
    }
    return sources;
}

function assembleCommonAssets(root, selectedTargets = [...targetNames], assets = []) {
    if (selectedTargets.some((name) => !targetNames.has(name))) throw Error("Unknown native asset target");
    const receiptFile = ownedPath(root, "app/build/dependencies/native-resources.json");
    let receipt;
    try {
        receipt = JSON.parse(fs.readFileSync(receiptFile, "utf8"));
    } catch (error) {
        if (error.code !== "ENOENT") throw error;
        receipt = {};
    }
    if (!receipt || typeof receipt !== "object" || Array.isArray(receipt))
        throw Error("Invalid native assembly receipt");
    const digest = (filename) => crypto.createHash("sha256").update(fs.readFileSync(filename)).digest("hex");
    const files = [];
    const prefixes = [];
    for (const name of selectedTargets) {
        const target = PLATFORM_ASSET_TARGETS[name];
        const destinationRoot = `app/build/native/${target.directory}/static/`;
        prefixes.push(destinationRoot);
        for (const [source, member] of assemblyInputs(root, name, assets)) {
            const relative = destinationRoot + member;
            const destination = ownedPath(root, relative);
            const hash = digest(ownedPath(root, source));
            const stat = fs.lstatSync(destination, { throwIfNoEntry: false });
            const previous = stat?.isFile() ? digest(destination) : undefined;
            if (stat && (!stat.isFile() || stat.nlink !== 1 || (previous !== hash && previous !== receipt[relative])))
                throw Error(`Refusing to replace unknown assembled asset: ${relative}`);
            files.push({ source, relative, destination, hash, previous });
        }
    }
    const current = new Set(files.map((file) => file.relative));
    const stale = [];
    for (const relative of Object.keys(receipt)) {
        if (!prefixes.some((prefix) => relative.startsWith(prefix)) || current.has(relative)) continue;
        if (!relativeFile(relative)) throw Error("Invalid native assembly receipt path");
        const filename = ownedPath(root, relative);
        if (fs.existsSync(filename)) {
            if (
                !fs.lstatSync(filename).isFile() ||
                fs.lstatSync(filename).nlink !== 1 ||
                digest(filename) !== receipt[relative]
            )
                throw Error(`Refusing to remove unknown assembled asset: ${relative}`);
            stale.push(filename);
        }
        delete receipt[relative];
    }
    for (const file of files) {
        if (file.previous !== file.hash) {
            ownedPath(root, file.relative);
            fs.mkdirSync(path.dirname(file.destination), { recursive: true });
            if (fs.existsSync(file.destination)) {
                if (digest(file.destination) !== file.previous)
                    throw Error("Assembled asset changed during preparation");
                const staged = `${file.destination}.cfw-${crypto.randomBytes(8).toString("hex")}`;
                try {
                    fs.copyFileSync(path.join(root, file.source), staged, fs.constants.COPYFILE_EXCL);
                    fs.renameSync(staged, file.destination);
                } finally {
                    fs.rmSync(staged, { force: true });
                }
            } else fs.copyFileSync(path.join(root, file.source), file.destination, fs.constants.COPYFILE_EXCL);
        }
        const descriptor = fs.openSync(file.destination, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
        try {
            const stat = fs.fstatSync(descriptor);
            if (
                !stat.isFile() ||
                stat.nlink !== 1 ||
                crypto.createHash("sha256").update(fs.readFileSync(descriptor)).digest("hex") !== file.hash
            )
                throw Error("Assembled asset identity changed during verification");
            if (process.platform !== "win32") fs.fchmodSync(descriptor, 0o644);
        } finally {
            fs.closeSync(descriptor);
        }
        receipt[file.relative] = file.hash;
    }
    for (const filename of stale) fs.unlinkSync(filename);
    fs.mkdirSync(path.dirname(receiptFile), { recursive: true });
    const stagedReceipt = `${receiptFile}.${crypto.randomUUID()}`;
    fs.writeFileSync(stagedReceipt, `${JSON.stringify(receipt, null, 2)}\n`, { flag: "wx" });
    try {
        fs.renameSync(stagedReceipt, receiptFile);
    } finally {
        fs.rmSync(stagedReceipt, { force: true });
    }
    return files.length;
}

if (require.main === module)
    prepareNativeAssets()
        .then((result) =>
            console.log(`Native assets: ${result.files} verified files (${result.digests} cached digests)`)
        )
        .catch((error) => {
            console.error(error.message);
            process.exitCode = 1;
        });

module.exports = {
    prepareNativeAssets,
    readNativeManifest,
    validateManifest,
    assembleCommonAssets,
    sameFileIdentity,
    ownedPath
};
