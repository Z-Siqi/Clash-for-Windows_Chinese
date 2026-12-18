"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { execFileSync } = require("node:child_process");
const { readNativeManifest } = require("../../../scripts/build/native-assets");
const { PLATFORM_ASSET_TARGETS } = require("../../main/src/shared/core/runtime/platform-assets");

test("native assets are pinned to reviewed public bytes, including all platform databases", () => {
    const manifest = readNativeManifest();
    assert.equal(manifest.revision, "c81e0c4f6d2ac2bf6c3dd9e1073f6942f1c44101");
    assert.equal(manifest.assets.length, 26);
    assert.equal(new Set(manifest.assets.map((asset) => asset.sha256)).size, 25);
    assert.equal(manifest.assets.filter((asset) => asset.path.endsWith("Country.mmdb")).length, 1);
    let outputs = 0;
    for (const asset of manifest.assets) {
        assert.equal(
            asset.mode,
            /\/(clash-linux|clash-darwin|sysproxy|clash-core-service)$/.test(asset.path) ? "0755" : "0644"
        );
        for (const name of asset.targets) {
            const target = PLATFORM_ASSET_TARGETS[name];
            const filename = asset.path.startsWith("app/build/native/common/")
                ? `app/build/native/${target.directory}/static/files/${asset.path.includes("/common/win/") ? "win/common/" + asset.path.split("/common/win/")[1] : "default/Country.mmdb"}`
                : asset.path;
            const bytes = fs.readFileSync(path.resolve(__dirname, "../../..", filename));
            assert.equal(bytes.length, asset.size);
            assert.equal(crypto.createHash("sha256").update(bytes).digest("hex"), asset.sha256, filename);
            outputs++;
        }
    }
    assert.equal(outputs, 33);
    assert.equal(manifest.assets.filter((asset) => asset.tapEntry).length, 3);
    for (const target of ["win-x64", "win-arm64"]) {
        const folder = path.resolve(__dirname, "../../build/native", target, "static/files/win/common/tun2socks");
        assert.equal(fs.existsSync(path.join(folder, "tap-windows-installer.exe")), false);
        assert.equal(fs.existsSync(path.join(folder, "tap-9.27.0/devcon.exe")), false);
        assert.equal(fs.existsSync(path.join(folder, "tap-9.27.0/tap0901.sys")), target === "win-x64");
    }
});

test("native bytes and assembled Windows common copies cannot reenter the source index", (context) => {
    const root = path.resolve(__dirname, "../../..");
    let files;
    try {
        const repository = execFileSync("git", ["rev-parse", "--show-toplevel"], {
            cwd: root,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "ignore"],
            windowsHide: true
        }).trim();
        if (fs.realpathSync(repository) !== fs.realpathSync(root))
            return context.skip("Source archive has no repository index; manifest and assembled hashes remain checked");
        files = execFileSync(
            "git",
            ["ls-files", "-z", "--", "app/main/resources", "app/build/native", "app/clash_core"],
            {
                cwd: root,
                encoding: "utf8",
                windowsHide: true
            }
        )
            .split("\0")
            .filter(Boolean);
    } catch (_noGit) {
        return context.skip("Source archive has no repository index; manifest and assembled hashes remain checked");
    }
    assert.deepEqual(
        files.filter((file) =>
            /\.(dll|exe|sys|mmdb|dylib)$|\/(clash-linux|clash-darwin|sysproxy|clash-core-service)$/.test(file)
        ),
        []
    );
    assert.deepEqual(
        files.filter((file) => file.startsWith("app/build/") || file.startsWith("app/clash_core/")),
        []
    );
    assert.ok(files.includes("app/main/resources/common/win/clash-core-service.ps1"));
});
