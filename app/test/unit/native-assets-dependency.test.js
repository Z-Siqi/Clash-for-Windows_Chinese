"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const {
    prepareNativeAssets,
    readNativeManifest,
    validateManifest,
    assembleCommonAssets,
    sameFileIdentity
} = require("../../../scripts/build/native-assets");

const bytes = Buffer.from("fixed native fixture bytes");

test("a corrupted upstream TAP archive cannot publish a driver or change its source", async (t) => {
    const state = fixture(t);
    const manifest = readNativeManifest();
    manifest.assets = manifest.assets.filter((asset) => asset.tapEntry);
    const options = {
        ...state.options,
        manifest,
        offline: false,
        selectedTargets: ["win-x64"],
        download: async (url, target, { maximum }) => {
            assert.equal(url, manifest.tapArchive.url);
            fs.writeFileSync(target, Buffer.alloc(maximum));
        }
    };
    await assert.rejects(prepareNativeAssets(options), /unknown native asset: tap.zip/);
    assert.equal(fs.existsSync(path.join(state.root, manifest.assets[0].path)), false);
    manifest.tapArchive.url = "https://fixture.test/unreviewed.zip";
    assert.throws(() => validateManifest(manifest), /Invalid native asset entry/);
});

test("Windows Node18/22 zero lstat device IDs preserve strict inode and known-volume checks", () => {
    const before = { ino: 9007199254740993n, dev: 0n };
    const opened = { ino: 9007199254740993n, dev: 2419580630n };
    assert.equal(sameFileIdentity(before, opened, "win32"), true);
    assert.equal(sameFileIdentity(before, opened, "linux"), false);
    assert.equal(sameFileIdentity(before, { ...opened, ino: 9007199254740992n }, "win32"), false);
    assert.equal(sameFileIdentity({ ...before, dev: 7n }, opened, "win32"), false);
});
function fixture(context) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-native-assets-"));
    context.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const sha256 = crypto.createHash("sha256").update(bytes).digest("hex");
    const gitBlob = crypto.createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
    const manifest = {
        version: 2,
        project: "Z-Siqi/Clash-for-Windows_Chinese",
        revision: "c81e0c4f6d2ac2bf6c3dd9e1073f6942f1c44101",
        assets: [
            {
                path: "app/build/native/linux-x64/static/files/linux/x64/clash-linux",
                targets: ["linux-x64"],
                sourcePath: "app/clash_core/linux-x64/static/files/linux/x64/clash-linux",
                gitBlob,
                sha256,
                size: bytes.length,
                mode: "0755"
            }
        ]
    };
    const cacheRoot = path.join(root, "cache");
    const output = path.join(root, manifest.assets[0].path);
    const cacheFile = path.join(cacheRoot, sha256);
    const options = { root, manifest, cacheRoot, offline: true, gitBlob: async () => undefined };
    return { root, manifest, output, cacheRoot, cacheFile, options };
}

test("verified local inputs seed a digest cache that restores an archive without Git or network", async (context) => {
    const state = fixture(context);
    fs.mkdirSync(path.dirname(state.output), { recursive: true });
    fs.writeFileSync(state.output, bytes);
    const download = async () => {
        throw Error("No network is permitted");
    };
    assert.deepEqual(await prepareNativeAssets({ ...state.options, download }), { files: 1, digests: 1, assembled: 0 });
    fs.unlinkSync(state.output);
    await prepareNativeAssets({ ...state.options, download });
    assert.deepEqual(fs.readFileSync(state.output), bytes);
    if (process.platform !== "win32") assert.equal(fs.statSync(state.output).mode & 0o777, 0o755);
    assert.deepEqual(fs.readdirSync(state.cacheRoot), [state.manifest.assets[0].sha256]);
});

test("a shallow checkout needs only its local blob object as an optional offline seed", async (context) => {
    const state = fixture(context);
    execFileSync("git", ["init", "--quiet", state.root], { windowsHide: true });
    const blob = execFileSync("git", ["hash-object", "-w", "--stdin"], {
        cwd: state.root,
        input: bytes,
        encoding: "utf8",
        windowsHide: true
    }).trim();
    assert.equal(blob, state.manifest.assets[0].gitBlob);
    const { gitBlob: _injected, ...options } = state.options;
    await prepareNativeAssets(options);
    assert.deepEqual(fs.readFileSync(state.output), bytes);
});

test("source archives can retrieve exact pinned public paths with bounded size and verify before publishing", async (context) => {
    const state = fixture(context);
    let calls = 0;
    await prepareNativeAssets({
        ...state.options,
        offline: false,
        download: async (source, destination, options) => {
            calls++;
            assert.equal(
                source,
                `https://raw.githubusercontent.com/Z-Siqi/Clash-for-Windows_Chinese/${state.manifest.revision}/${state.manifest.assets[0].sourcePath}`
            );
            assert.equal(options.maximum, bytes.length);
            fs.writeFileSync(destination, bytes, { flag: "wx" });
        }
    });
    assert.equal(calls, 1);
    assert.deepEqual(fs.readFileSync(state.output), bytes);
});

test("unknown destination bytes stop preflight without replacement or partial restoration", async (context) => {
    const state = fixture(context);
    fs.mkdirSync(path.dirname(state.output), { recursive: true });
    const unknown = Buffer.alloc(bytes.length, 42);
    fs.writeFileSync(state.output, unknown);
    await assert.rejects(
        prepareNativeAssets({ ...state.options, gitBlob: async () => bytes }),
        /Refusing to replace unknown/
    );
    assert.deepEqual(fs.readFileSync(state.output), unknown);
    assert.deepEqual(fs.readdirSync(state.cacheRoot), []);
});

test("unknown cached bytes are never overwritten", async (context) => {
    const state = fixture(context);
    fs.mkdirSync(state.cacheRoot);
    const unknown = Buffer.from("unrecognized local cache");
    fs.writeFileSync(state.cacheFile, unknown);
    await assert.rejects(
        prepareNativeAssets({ ...state.options, gitBlob: async () => bytes }),
        /Refusing to replace unknown/
    );
    assert.deepEqual(fs.readFileSync(state.cacheFile), unknown);
    assert.equal(fs.existsSync(state.output), false);
});

test("incorrect downloads and offline misses clean only owned staging and publish nothing", async (context) => {
    const state = fixture(context);
    await assert.rejects(prepareNativeAssets(state.options), /unavailable offline/);
    await assert.rejects(
        prepareNativeAssets({
            ...state.options,
            offline: false,
            download: async (_source, destination) => {
                fs.writeFileSync(destination, Buffer.alloc(bytes.length, 17), { flag: "wx" });
            }
        }),
        /Refusing to replace unknown/
    );
    assert.equal(fs.existsSync(state.output), false);
    assert.deepEqual(fs.readdirSync(state.cacheRoot), []);
});

test("asset manifests reject traversal, duplicate paths, malformed hashes and unbounded sizes", (context) => {
    const state = fixture(context);
    for (const patch of [
        { path: "../outside" },
        { path: "app/main/resources/common/win/injected.exe" },
        { path: "app/build/native/../outside" },
        { sourcePath: "https://example.test" },
        { sourcePath: "app/clash_core/linux-x64/static/files/linux/x64/clash-linux?extra=data" },
        { sha256: "f" },
        { gitBlob: "HEAD:filename" },
        { size: 65 * 1024 * 1024 },
        { mode: "0777" }
    ]) {
        assert.throws(
            () => validateManifest({ ...state.manifest, assets: [{ ...state.manifest.assets[0], ...patch }] }),
            /Invalid/
        );
    }
    assert.throws(
        () => validateManifest({ ...state.manifest, assets: [state.manifest.assets[0], state.manifest.assets[0]] }),
        /Invalid/
    );
});

test("restoration refuses existing symlink ancestors and leaves external files untouched", async (context) => {
    const state = fixture(context);
    const external = path.join(state.root, "external");
    fs.mkdirSync(external);
    fs.writeFileSync(path.join(external, "keep"), "private fixture");
    fs.mkdirSync(path.join(state.root, "app"));
    fs.symlinkSync(external, path.join(state.root, "app/build"), process.platform === "win32" ? "junction" : "dir");
    await assert.rejects(prepareNativeAssets({ ...state.options, gitBlob: async () => bytes }), /symlink/);
    assert.deepEqual(fs.readdirSync(external), ["keep"]);
});

test("matching hardlinked output bytes cannot cause an external file's mode to be changed", async (context) => {
    const state = fixture(context);
    const external = path.join(state.root, "external-native");
    fs.writeFileSync(external, bytes, { mode: 0o600 });
    const mode = fs.statSync(external).mode;
    fs.mkdirSync(path.dirname(state.output), { recursive: true });
    fs.linkSync(external, state.output);
    await assert.rejects(prepareNativeAssets(state.options), /Refusing to replace unknown/);
    assert.deepEqual(fs.readFileSync(external), bytes);
    assert.equal(fs.statSync(external).mode, mode);
});

test("one common source assembles both Windows architectures and database assets for all six targets", (context) => {
    const state = fixture(context);
    const common = path.join(state.root, "app/main/resources/common");
    fs.mkdirSync(path.join(common, "win"), { recursive: true });
    const database = readNativeManifest().assets.find((asset) => asset.path.endsWith("Country.mmdb"));
    fs.mkdirSync(path.dirname(path.join(state.root, database.path)), { recursive: true });
    fs.writeFileSync(path.join(common, "win/helper.ps1"), "reviewed helper");
    fs.writeFileSync(path.join(state.root, database.path), bytes);
    assert.equal(assembleCommonAssets(state.root, undefined, [database]), 8);
    for (const directory of ["win-x64", "win-arm64", "linux-x64", "linux-arm64", "darwin-x64", "darwin-arm64"]) {
        const files = path.join(state.root, "app/build/native", directory, "static/files");
        assert.deepEqual(fs.readFileSync(path.join(files, "default/Country.mmdb")), bytes);
        assert.equal(fs.existsSync(path.join(files, "win/common/helper.ps1")), directory.startsWith("win-"));
    }
    fs.writeFileSync(path.join(common, "win/helper.ps1"), "reviewed source update");
    assembleCommonAssets(state.root, undefined, [database]);
    assert.equal(
        fs.readFileSync(path.join(state.root, "app/build/native/win-arm64/static/files/win/common/helper.ps1"), "utf8"),
        "reviewed source update"
    );
});

test("a clean build only assembles selected resources and never publishes binaries into the input tree", async (t) => {
    const state = fixture(t);
    const resources = path.join(state.root, "app/main/resources");
    const source = path.join(resources, "targets/linux-x64/service/core-hashes.json");
    fs.mkdirSync(path.dirname(source), { recursive: true });
    fs.writeFileSync(source, "reviewed allow-list");
    await prepareNativeAssets({ ...state.options, selectedTargets: ["linux-x64"], gitBlob: async () => bytes });
    assert.deepEqual(fs.readdirSync(resources), ["targets"]);
    assert.deepEqual(fs.readdirSync(path.join(resources, "targets/linux-x64")), ["service"]);
    assert.deepEqual(fs.readdirSync(path.join(state.root, "app/build/native")), ["linux-x64"]);
    assert.deepEqual(fs.readFileSync(state.output), bytes);
    assert.equal(
        fs.readFileSync(path.join(path.dirname(state.output), "service/core-hashes.json"), "utf8"),
        "reviewed allow-list"
    );
    assert.equal(fs.existsSync(path.join(state.root, "app/clash_core")), false);
    fs.writeFileSync(path.join(resources, "targets/linux-x64/stray.exe"), bytes);
    assert.throws(() => assembleCommonAssets(state.root, ["linux-x64"]), /Unexpected native resource/);
});

test("publishing an assembly receipt never rewrites another hard link", (context) => {
    const { root } = fixture(context);
    const receipt = path.join(root, "app/build/dependencies/native-resources.json");
    fs.mkdirSync(path.dirname(receipt), { recursive: true });
    const original = path.join(root, "original.json");
    fs.writeFileSync(original, "{}");
    fs.linkSync(original, receipt);
    assembleCommonAssets(root, ["linux-x64"]);
    assert.equal(fs.readFileSync(original, "utf8"), "{}");
    assert.equal(fs.statSync(receipt).nlink, 1);
});

test("assembly preserves unknown edits and retires only receipt-identified stale outputs", (context) => {
    const state = fixture(context);
    const common = path.join(state.root, "app/main/resources/common/win");
    fs.mkdirSync(common, { recursive: true });
    const source = path.join(common, "helper.ps1");
    fs.writeFileSync(source, "reviewed helper");
    assembleCommonAssets(state.root, ["win-x64"]);
    const output = path.join(state.root, "app/build/native/win-x64/static/files/win/common/helper.ps1");
    fs.writeFileSync(output, "developer edit");
    assert.throws(() => assembleCommonAssets(state.root, ["win-x64"]), /Refusing to replace unknown/);
    fs.unlinkSync(source);
    assert.throws(() => assembleCommonAssets(state.root, ["win-x64"]), /Refusing to remove unknown/);
    assert.equal(fs.readFileSync(output, "utf8"), "developer edit");
    fs.writeFileSync(output, "reviewed helper");
    assert.equal(assembleCommonAssets(state.root, ["win-x64"]), 0);
    assert.equal(fs.existsSync(output), false);
});

test("assembled outputs reject matching hardlinks before applying generated file modes", (context) => {
    const state = fixture(context);
    const common = path.join(state.root, "app/main/resources/common/win");
    fs.mkdirSync(common, { recursive: true });
    fs.writeFileSync(path.join(common, "helper.ps1"), "reviewed helper");
    assembleCommonAssets(state.root, ["win-x64"]);
    const output = path.join(state.root, "app/build/native/win-x64/static/files/win/common/helper.ps1");
    const external = path.join(state.root, "external-helper");
    fs.writeFileSync(external, "reviewed helper", { mode: 0o600 });
    const mode = fs.statSync(external).mode;
    fs.unlinkSync(output);
    fs.linkSync(external, output);
    assert.throws(() => assembleCommonAssets(state.root, ["win-x64"]), /Refusing to replace unknown/);
    assert.equal(fs.statSync(external).mode, mode);
});
