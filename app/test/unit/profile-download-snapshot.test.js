"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const yaml = require("../../main/node_modules/yaml");
const { createProfilesRepository } = require("../../main/src/shared/features/profiles/profiles-repository");
const { ProfileDownloadSnapshot } = require("../../main/src/main/features/profiles/profile-download-snapshot");

test("the download snapshot waits for the injected index writer and preserves its saved policy and metadata", async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-snapshot-queue-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const folder = path.join(root, "profiles");
    fs.mkdirSync(folder);
    fs.writeFileSync(path.join(folder, "list.yml"), "files: []\nindex: -1");
    fs.writeFileSync(path.join(root, "config.yaml"), "mixed-port: 12345");
    let release, entered, snapshotQueued;
    const gate = new Promise((resolve) => {
        release = resolve;
    });
    const writing = new Promise((resolve) => {
        entered = resolve;
    });
    const reading = new Promise((resolve) => {
        snapshotQueued = resolve;
    });
    const repository = createProfilesRepository({
        path,
        yaml,
        fs: {
            ...fs,
            promises: {
                ...fs.promises,
                async rename(from, to) {
                    if (path.basename(to) === "list.yml") {
                        entered();
                        await gate;
                    }
                    return fs.promises.rename(from, to);
                }
            }
        }
    });
    const savedSettings = { profileParsersText: "saved parser policy", showNotifications: false };
    const reader = new ProfileDownloadSnapshot({
        paths: path,
        environment: { homes: [root], tempDirectory: root, platform: process.platform },
        storage: {
            realpath: (file) => fs.promises.realpath(file),
            settings: { loadAsync: async () => savedSettings },
            profiles: {
                loadAsync: (directory) => {
                    snapshotQueued();
                    return repository.loadAsync(directory);
                }
            },
            readText: (file) => fs.promises.readFile(file, "utf8")
        },
        serialization: { parse: yaml.parse },
        policy: { timeout: () => 120000, timeoutMessage: () => "Timeout" }
    });
    const saved = repository.saveAsync(folder, {
        files: [{ time: "saved.yml", name: "retained" }],
        index: -1,
        custom: 42
    });
    await writing;
    let completed = false;
    const pending = reader
        .read(
            reader.validate({
                home: root,
                url: "https://example.invalid/profile",
                headersString: "",
                settings: { profileParsersText: "untrusted renderer policy" }
            })
        )
        .then((snapshot) => {
            completed = true;
            return snapshot;
        });
    await reading;
    assert.equal(completed, false);
    release();
    await saved;
    const snapshot = await pending;
    assert.equal(snapshot.payload.app.profiles.custom, 42);
    assert.equal(snapshot.payload.app.profiles.files[0].name, "retained");
    assert.equal(snapshot.payload.app.profiles.index, -1);
    assert.equal(snapshot.payload.app.settings, savedSettings);
    assert.deepEqual(snapshot.payload.app.confData, { "mixed-port": 12345 });
});

test("snapshot validation rejects unsupported homes and protocols before any repository or filesystem read", () => {
    const fail = () => {
        assert.fail("untrusted request must not read saved data");
    };
    const reader = new ProfileDownloadSnapshot({
        paths: path,
        environment: { homes: [path.resolve("isolated")], tempDirectory: "isolated", platform: process.platform },
        storage: { realpath: fail, settings: { loadAsync: fail }, profiles: { loadAsync: fail }, readText: fail },
        serialization: { parse: fail },
        policy: { timeout: fail, timeoutMessage: fail }
    });
    assert.throws(
        () => reader.validate({ home: path.resolve("other"), url: "https://example.invalid/", headersString: "" }),
        /home/
    );
    assert.throws(
        () => reader.validate({ home: path.resolve("isolated"), url: "file:///outside", headersString: "" }),
        /request/
    );
});

test("default directory aliases cannot escape home while an explicitly saved custom profile directory remains supported", async () => {
    const root = path.resolve("isolated"),
        outside = path.resolve("saved-custom");
    const saved = {};
    let reads = 0;
    const reader = new ProfileDownloadSnapshot({
        paths: path,
        environment: { homes: [root], tempDirectory: root, platform: process.platform },
        storage: {
            realpath: async (file) => (file === path.join(root, "profiles") ? outside : file),
            settings: { loadAsync: async () => saved },
            profiles: {
                loadAsync: async (folder) => {
                    reads++;
                    assert.equal(folder, outside);
                    return { files: [], index: -1 };
                }
            },
            readText: async () => "{}"
        },
        serialization: { parse: yaml.parse },
        policy: { timeout: () => 120000, timeoutMessage: () => "Timeout" }
    });
    const request = reader.validate({ home: root, url: "https://example.invalid/profile", headersString: "" });
    await assert.rejects(reader.read(request), /directory escapes/);
    assert.equal(reads, 0);
    saved.profilePath = outside;
    const snapshot = await reader.read(request);
    assert.equal(snapshot.payload.app.profilesPath, outside);
    assert.equal(reads, 1);
    assert.deepEqual(saved, { profilePath: outside });
});
