"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ProfileFilesService } = require("../../main/src/main/features/profiles/profile-files-service");
const { writeAtomicAsync } = require("../../main/src/shared/core/storage/atomic-file");
const { ProfilesRepository } = require("../../main/src/shared/features/profiles/profiles-repository");
const yaml = require("../../main/node_modules/yaml");
const { createHash } = require("node:crypto");
if (!globalThis.crypto) globalThis.crypto = require("node:crypto").webcrypto;

async function publish(file, content) {
    let identity;
    await writeAtomicAsync({
        fs,
        path,
        file,
        content,
        onPublishing: (stat) => {
            identity = { stat, digest: createHash("sha256").update(content).digest("hex") };
        }
    });
    return identity;
}

for (const adoptedBy of ["list.yml", ".list.yml.valid", "existing backup", "untouched"]) {
    test(`discard rechecks external ownership during content verification via ${adoptedBy}`, async (t) => {
        const folder = await fs.promises.mkdtemp(path.join(os.tmpdir(), "cfw-discard-adopted-"));
        t.after(() => fs.promises.rm(folder, { recursive: true, force: true }));
        const time = "1760000000000-12345678-1234-1234-1234-123456789abc.yml";
        const file = path.join(folder, time);
        const list = path.join(folder, "list.yml");
        const backup = path.join(folder, ".list.yml.valid");
        const empty = yaml.stringify({ files: [], index: -1 });
        const adopted = yaml.stringify({ files: [{ time }], index: 0 });
        await fs.promises.writeFile(list, empty);
        if (adoptedBy === "existing backup") await fs.promises.writeFile(backup, empty);
        const publication = await publish(file, "fixture");
        const sender = { mainFrame: {}, isDestroyed: () => false };
        const target = adoptedBy === "list.yml" ? list : backup;
        let verifying = false,
            seen = false;
        const io = {
            ...fs,
            promises: {
                ...fs.promises,
                async open(name, ...args) {
                    if (name === file && verifying) {
                        seen = true;
                        if (adoptedBy !== "untouched") await fs.promises.writeFile(target, adopted);
                    }
                    return fs.promises.open(name, ...args);
                }
            }
        };
        const service = new ProfileFilesService({
            fs: io,
            path,
            directories: {
                home: async () => folder,
                profiles: async () => folder,
                localFile: async (_folder, name) => path.join(folder, name),
                normalize: (value) => value
            },
            profiles: new ProfilesRepository({ fs: io, path, yaml }),
            getMainWindow: () => ({ webContents: sender })
        });
        const event = { sender, senderFrame: sender.mainFrame };
        const request = { home: folder, profilesPath: folder, time };
        await service.authorizeDownload(event, folder, folder, time, publication);
        verifying = true;
        const discarded = await service.execute(event, "discard-download", request);
        assert.equal(seen, true);
        assert.equal(discarded, adoptedBy === "untouched");
        if (adoptedBy === "untouched") {
            assert.equal(fs.existsSync(file), false);
            return;
        }
        assert.equal(await fs.promises.readFile(target, "utf8"), adopted);
        assert.equal(await fs.promises.readFile(file, "utf8"), "fixture");
        verifying = false;
        await fs.promises.writeFile(target, empty);
        assert.equal(await service.execute(event, "discard-download", request), false, "the old grant was retired");
        assert.equal(await fs.promises.readFile(file, "utf8"), "fixture");
    });
}

test("discard only removes an unindexed generated download within the current document", async (t) => {
    const folder = await fs.promises.mkdtemp(path.join(os.tmpdir(), "cfw-discard-"));
    t.after(() => fs.promises.rm(folder, { recursive: true, force: true }));
    const time = "1760000000000-12345678-1234-1234-1234-123456789abc.yml";
    const file = path.join(folder, time);
    const publication = await publish(file, "fixture");
    const sender = { mainFrame: {}, isDestroyed: () => false };
    let indexed = false,
        indexTime = time,
        invalidate = false,
        service;
    const io = {
        ...fs,
        promises: {
            ...fs.promises,
            async lstat(name, options) {
                const stat = await fs.promises.lstat(name, options);
                if (invalidate) service.indexWriteAccepted();
                return stat;
            }
        }
    };
    service = new ProfileFilesService({
        fs: io,
        path,
        directories: {
            home: async () => folder,
            profiles: async () => folder,
            localFile: async (_folder, name) => path.join(folder, name),
            normalize: (value) => value
        },
        profiles: {
            cleanup: async (_folder, action) =>
                action(
                    { files: indexed ? [{ time: indexTime }] : [] },
                    () => true,
                    async () => true
                )
        },
        getMainWindow: () => ({ webContents: sender })
    });
    const event = { sender, senderFrame: sender.mainFrame };
    const request = { home: folder, profilesPath: folder, time };
    await assert.rejects(service.execute(event, "discard-download", { ...request, time: "list.yml" }));
    // A matching filename alone cannot authorize deletion of a local profile.
    assert.equal(await service.execute(event, "discard-download", request), false);
    await service.authorizeDownload(event, folder, folder, time);
    assert.equal(
        await service.execute(event, "discard-download", request),
        false,
        "no grant without the publishing file identity"
    );
    await service.authorizeDownload(event, folder, folder, time, { ...publication, digest: "1".repeat(64) });
    assert.equal(await service.execute(event, "discard-download", request), false);
    await service.authorizeDownload(event, folder, folder, time, publication);
    indexed = true;
    assert.equal(await service.execute(event, "discard-download", request), false);
    // A different spelling can still identify the same file on the filesystem.
    indexTime = time.toUpperCase();
    await service.authorizeDownload(event, folder, folder, time, publication);
    assert.equal(await service.execute(event, "discard-download", request), false);
    indexTime = "alias.yml";
    await service.authorizeDownload(event, folder, folder, time, publication);
    await fs.promises.link(file, path.join(folder, indexTime));
    assert.equal(await service.execute(event, "discard-download", request), false);
    await fs.promises.unlink(path.join(folder, indexTime));
    indexed = false;
    await service.authorizeDownload(event, folder, folder, time, publication);
    invalidate = true;
    assert.equal(await service.execute(event, "discard-download", request), false);
    assert.equal(await fs.promises.readFile(file, "utf8"), "fixture");
    invalidate = false;
    assert.equal(await service.execute(event, "discard-download", request), true);
    assert.equal(await service.execute(event, "discard-download", request), false);
});

test("download grants reject replacement files and expire", async (t) => {
    const folder = await fs.promises.mkdtemp(path.join(os.tmpdir(), "cfw-discard-identity-"));
    t.after(() => fs.promises.rm(folder, { recursive: true, force: true }));
    const time = "1760000000000-12345678-1234-1234-1234-123456789abc.yml";
    const file = path.join(folder, time);
    const publication = await publish(file, "download");
    const sender = { mainFrame: {}, isDestroyed: () => false };
    const service = new ProfileFilesService({
        fs,
        path,
        directories: {
            home: async () => folder,
            profiles: async () => folder,
            localFile: async (_folder, name) => path.join(folder, name),
            normalize: (value) => value
        },
        profiles: {
            cleanup: async (_folder, action) =>
                action(
                    { files: [] },
                    () => true,
                    async () => true
                )
        },
        getMainWindow: () => ({ webContents: sender })
    });
    const event = { sender, senderFrame: sender.mainFrame };
    const request = { home: folder, profilesPath: folder, time };
    await service.authorizeDownload(event, folder, folder, time, publication);
    await fs.promises.writeFile(file, "replacement with a different size");
    assert.equal(await service.execute(event, "discard-download", request), false);
    const replacement = await publish(file, "replacement with a different size");
    await service.authorizeDownload(event, folder, folder, time, replacement);
    sender.mainFrame = {};
    const next = { sender, senderFrame: sender.mainFrame };
    assert.equal(await service.execute(next, "discard-download", request), false);
    await service.authorizeDownload(next, folder, folder, time, replacement);
    const now = Date.now();
    t.mock.method(Date, "now", () => now + 120001);
    assert.equal(await service.execute(next, "discard-download", request), false);
    assert.equal(await fs.promises.readFile(file, "utf8"), "replacement with a different size");
});
