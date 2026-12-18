"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { ProfileFilesService } = require("../../main/src/main/features/profiles/profile-files-service");

test("discard only removes an unindexed generated download within the current document", async (t) => {
    const folder = await fs.promises.mkdtemp(path.join(os.tmpdir(), "cfw-discard-"));
    t.after(() => fs.promises.rm(folder, { recursive: true, force: true }));
    const time = "1760000000000-12345678-1234-1234-1234-123456789abc.yml";
    const file = path.join(folder, time);
    await fs.promises.writeFile(file, "fixture");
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
            cleanup: async (_folder, action) => action({ files: indexed ? [{ time: indexTime }] : [] }, () => true)
        },
        getMainWindow: () => ({ webContents: sender })
    });
    const event = { sender, senderFrame: sender.mainFrame };
    const request = { home: folder, profilesPath: folder, time };
    await assert.rejects(service.execute(event, "discard-download", { ...request, time: "list.yml" }));
    // A matching filename alone cannot authorize deletion of a local profile.
    assert.equal(await service.execute(event, "discard-download", request), false);
    await service.authorizeDownload(event, folder, folder, time);
    indexed = true;
    assert.equal(await service.execute(event, "discard-download", request), false);
    // A different spelling can still identify the same file on the filesystem.
    indexTime = time.toUpperCase();
    await service.authorizeDownload(event, folder, folder, time);
    assert.equal(await service.execute(event, "discard-download", request), false);
    indexTime = "alias.yml";
    await service.authorizeDownload(event, folder, folder, time);
    await fs.promises.link(file, path.join(folder, indexTime));
    assert.equal(await service.execute(event, "discard-download", request), false);
    await fs.promises.unlink(path.join(folder, indexTime));
    indexed = false;
    await service.authorizeDownload(event, folder, folder, time);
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
    await fs.promises.writeFile(file, "download");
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
        profiles: { cleanup: async (_folder, action) => action({ files: [] }, () => true) },
        getMainWindow: () => ({ webContents: sender })
    });
    const event = { sender, senderFrame: sender.mainFrame };
    const request = { home: folder, profilesPath: folder, time };
    await service.authorizeDownload(event, folder, folder, time);
    await fs.promises.writeFile(file, "replacement with a different size");
    assert.equal(await service.execute(event, "discard-download", request), false);
    await service.authorizeDownload(event, folder, folder, time);
    const now = Date.now();
    t.mock.method(Date, "now", () => now + 120001);
    assert.equal(await service.execute(event, "discard-download", request), false);
    assert.equal(await fs.promises.readFile(file, "utf8"), "replacement with a different size");
});
