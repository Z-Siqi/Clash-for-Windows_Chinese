"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const path = require("node:path");
const { UpdateDownloads } = require("../../main/src/main/features/download/register-download-ipc");
const url = "https://github.com/Z-Siqi/Clash-for-Windows_Chinese/releases/download/v1/update.exe";
function fixture(mkdtemp = async () => "/temporary/private-update", storage = {}, clock = {}) {
    const messages = [],
        requested = [],
        session = new EventEmitter();
    const owner = Object.assign(new EventEmitter(), {
        mainFrame: {},
        session,
        isDestroyed: () => false,
        downloadURL: (value) => requested.push(value),
        send: (...args) => messages.push(args)
    });
    const downloads = new UpdateDownloads({
        getMainWindow: () => ({ webContents: owner }),
        app: { getPath: () => "/temporary" },
        fs: {
            promises: {
                mkdtemp,
                lstat: async (file) => {
                    if (file.endsWith(".exe") || file.endsWith(".crdownload"))
                        throw Object.assign(Error("missing"), { code: "ENOENT" });
                    return { isDirectory: () => true, isSymbolicLink: () => false };
                },
                rm: async () => {},
                rmdir: async () => {},
                ...storage
            }
        },
        path: path.posix,
        platform: "win32",
        ...clock
    });
    const event = { sender: owner, senderFrame: owner.mainFrame };
    return { downloads, owner, event, session, messages, requested };
}
function observeStorage(fs) {
    let finish,
        count = 0;
    const observed = new Promise((resolve) => {
        finish = resolve;
    });
    return {
        observed,
        async lstat(file, options) {
            try {
                return await fs.lstat(file, options);
            } finally {
                if ((file.endsWith(".exe") || file.endsWith(".crdownload")) && ++count === 2) setImmediate(finish);
            }
        }
    };
}
function item() {
    const value = Object.assign(new EventEmitter(), {
        getURLChain: () => [url],
        setSavePath(file) {
            this.file = file;
        },
        isPaused: () => false,
        getReceivedBytes: () => 25,
        getTotalBytes: () => 100,
        cancel() {
            this.cancelled = (this.cancelled || 0) + 1;
        }
    });
    return value;
}
test("a rejected save path cancels the native item and releases its empty directory", async (t) => {
    const fs = require("node:fs/promises");
    const root = await fs.mkdtemp(path.join(require("node:os").tmpdir(), "cfw-save-path-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    let finish;
    const released = new Promise((resolve) => {
        finish = resolve;
    });
    const f = fixture(() => fs.mkdtemp(path.join(root, "request-")), {
        lstat: fs.lstat,
        rmdir: async (dir) => {
            await fs.rmdir(dir);
            finish();
        }
    });
    await f.downloads.start(f.event, url);
    const transfer = item();
    transfer.setSavePath = () => {
        throw Error("path rejected");
    };
    f.session.emit("will-download", {}, transfer, f.owner);
    await released;
    assert.equal(transfer.cancelled, 1);
    assert.deepEqual(await fs.readdir(root), []);
    transfer.emit("done", {}, "cancelled");
    assert.deepEqual(f.messages, [["download", "failed", "interrupted"]]);
    f.downloads.close();
});

test("cancellation before first progress releases partial output after native completion", async (t) => {
    const fs = require("node:fs/promises");
    const root = await fs.mkdtemp(path.join(require("node:os").tmpdir(), "cfw-early-cancel-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    let finish;
    const released = new Promise((resolve) => {
        finish = resolve;
    });
    const f = fixture(() => fs.mkdtemp(path.join(root, "request-")), {
        lstat: fs.lstat,
        unlink: fs.unlink,
        rmdir: async (dir) => {
            await fs.rmdir(dir);
            finish();
        }
    });
    const target = await f.downloads.start(f.event, url);
    const transfer = item();
    f.session.emit("will-download", {}, transfer, f.owner);
    await fs.writeFile(target + ".crdownload", "partial");
    f.downloads.close();
    assert.equal(transfer.cancelled, 1);
    transfer.emit("done", {}, "cancelled");
    await released;
    assert.deepEqual(await fs.readdir(root), []);
    assert.deepEqual(f.messages, []);
});
test("update download ownership survives routes and retires native progress and cancellation on document replacement", async () => {
    const f = fixture(),
        target = await f.downloads.start(f.event, url),
        transfer = item();
    f.session.emit("will-download", {}, transfer, {});
    assert.equal(transfer.file, undefined);
    f.session.emit("will-download", {}, transfer, f.owner);
    assert.equal(transfer.file, target);
    f.owner.emit("did-start-navigation", {}, "file:///dashboard#/general", true, true);
    transfer.emit("updated", {}, "progressing");
    assert.deepEqual(f.messages, [["download", "downloading", 0.25]]);
    f.owner.emit("did-start-navigation", {}, "file:///dashboard", false, true);
    assert.equal(transfer.cancelled, 1);
    transfer.emit("updated", {}, "progressing");
    transfer.emit("done", {}, "completed");
    assert.equal(f.messages.length, 1);
    await f.downloads.start(f.event, url);
    f.downloads.close();
    f.downloads.close();
});
test("a replaced document cannot launch a late private target or retire a newer download reservation", async () => {
    let complete,
        count = 0;
    const pending = new Promise((resolve) => {
        complete = resolve;
    });
    const f = fixture(() => (++count === 1 ? pending : Promise.resolve("/temporary/new-update")));
    const obsolete = f.downloads.start(f.event, url);
    assert.throws(() => f.downloads.start(f.event, url), /Invalid download request/);
    f.owner.emit("did-start-navigation", {}, "file:///dashboard", false, true);
    const current = await f.downloads.start(f.event, url);
    complete("/temporary/old-update");
    await assert.rejects(obsolete, /document was replaced/);
    assert.deepEqual(f.requested, [url]);
    const transfer = item();
    f.session.emit("will-download", {}, transfer, f.owner);
    assert.equal(transfer.file, current);
    transfer.emit("done", {}, "completed");
    assert.deepEqual(f.messages, [["download", "completed"]]);
    f.downloads.close();
});
test("failed download startup releases its reservation and allows a safe retry", async () => {
    const f = fixture();
    f.owner.downloadURL = () => {
        throw Error("native download unavailable");
    };
    await assert.rejects(f.downloads.start(f.event, url), /unavailable/);
    f.owner.downloadURL = () => {};
    assert.equal(await f.downloads.start(f.event, url), "/temporary/private-update/cfw-update.exe");
    f.downloads.close();
});

test("updater releases failed allocations and partial files, retaining delivered installers and foreign files", async (t) => {
    const fs = require("node:fs/promises");
    const root = await fs.mkdtemp(path.join(require("node:os").tmpdir(), "cfw-private-updates-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const allocate = () => fs.mkdtemp(path.join(root, "request-"));
    let released;
    const cleaned = new Promise((resolve) => {
        released = resolve;
    });
    const observations = observeStorage(fs);
    const f = fixture(allocate, {
        lstat: observations.lstat,
        unlink: fs.unlink,
        rmdir: async (directory) => {
            try {
                await fs.rmdir(directory);
            } finally {
                if (path.basename(directory) === failedFolder) released();
            }
        }
    });
    let failedFolder = "";
    const start = f.owner.downloadURL;
    f.owner.downloadURL = () => {
        throw Error("startup failed");
    };
    await assert.rejects(f.downloads.start(f.event, url), /startup failed/);
    assert.deepEqual(await fs.readdir(root), []);
    f.owner.downloadURL = start;
    const failed = await f.downloads.start(f.event, url);
    failedFolder = path.basename(path.dirname(failed));
    const partial = item();
    f.session.emit("will-download", {}, partial, f.owner);
    await fs.writeFile(failed, "partial");
    await fs.writeFile(failed + ".crdownload", "partial");
    await fs.writeFile(path.join(path.dirname(failed), "foreign"), "keep");
    partial.emit("updated", {}, "progressing");
    await observations.observed;
    partial.emit("done", {}, "cancelled");
    await cleaned;
    assert.deepEqual(await fs.readdir(path.dirname(failed)), ["foreign"]);
    const delivered = await f.downloads.start(f.event, url);
    const installer = item();
    f.session.emit("will-download", {}, installer, f.owner);
    await fs.writeFile(delivered, "complete");
    installer.emit("done", {}, "completed");
    f.downloads.close();
    assert.equal(await fs.readFile(delivered, "utf8"), "complete");
});

test("replaced update directory never receives cleanup operations", async () => {
    const removed = [];
    let ino = 1;
    const f = fixture(undefined, {
        lstat: async (file) => {
            if (file.endsWith(".exe") || file.endsWith(".crdownload"))
                throw Object.assign(Error("missing"), { code: "ENOENT" });
            return { ino, dev: 2, isDirectory: () => true, isSymbolicLink: () => false };
        },
        rm: async (file) => removed.push(file),
        rmdir: async (dir) => removed.push(dir)
    });
    await f.downloads.start(f.event, url);
    ino++;
    f.downloads.close();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(removed, []);
});

test("completed installers survive a failed renderer notification", async (t) => {
    const fs = require("node:fs/promises");
    const root = await fs.mkdtemp(path.join(require("node:os").tmpdir(), "cfw-delivered-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const observations = observeStorage(fs);
    const f = fixture(() => fs.mkdtemp(path.join(root, "request-")), {
        lstat: observations.lstat,
        unlink: fs.unlink,
        rmdir: fs.rmdir
    });
    const target = await f.downloads.start(f.event, url);
    const transfer = item();
    f.session.emit("will-download", {}, transfer, f.owner);
    await fs.writeFile(target, "installer");
    transfer.emit("updated", {}, "progressing");
    await observations.observed;
    f.owner.send = () => {
        throw Error("renderer closed");
    };
    transfer.emit("done", {}, "completed");
    f.downloads.close();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(await fs.readFile(target, "utf8"), "installer");
    assert.equal(transfer.cancelled, undefined);
});

test("failed downloads retain replaced and unobserved files", async (t) => {
    const fs = require("node:fs/promises");
    const root = await fs.mkdtemp(path.join(require("node:os").tmpdir(), "cfw-replaced-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    let cleanupFinished;
    const cleanup = new Promise((resolve) => {
        cleanupFinished = resolve;
    });
    const observations = observeStorage(fs);
    const f = fixture(() => fs.mkdtemp(path.join(root, "request-")), {
        lstat: observations.lstat,
        unlink: fs.unlink,
        rmdir: async (dir) => {
            try {
                await fs.rmdir(dir);
            } finally {
                cleanupFinished();
            }
        }
    });
    const target = await f.downloads.start(f.event, url);
    const transfer = item();
    f.session.emit("will-download", {}, transfer, f.owner);
    await fs.writeFile(target, "partial");
    transfer.emit("updated", {}, "progressing");
    await observations.observed;
    await fs.rename(target, target + ".original");
    await fs.writeFile(target, "other writer");
    await fs.writeFile(target + ".crdownload", "unobserved");
    transfer.emit("done", {}, "cancelled");
    await cleanup;
    assert.equal(await fs.readFile(target, "utf8"), "other writer");
    assert.equal(await fs.readFile(target + ".crdownload", "utf8"), "unobserved");
    f.downloads.close();
});

function downloadClock() {
    const timers = new Set();
    return {
        timers,
        schedule(callback, delay) {
            const timer = { callback, delay };
            timers.add(timer);
            return timer;
        },
        cancelTimer(timer) {
            timers.delete(timer);
        },
        fire(delay) {
            const timer = [...timers].find((entry) => entry.delay === delay);
            assert.ok(timer, `missing timer ${delay}`);
            timers.delete(timer);
            timer.callback();
            return timer;
        }
    };
}

test("a missing native start times out, releases the reservation and rejects only its late event", async () => {
    const clock = downloadClock(),
        removed = [];
    const f = fixture(undefined, { rmdir: async (directory) => removed.push(directory) }, clock);
    await f.downloads.start(f.event, url);
    clock.fire(30000);
    assert.deepEqual(f.messages, [["download", "failed", "timeout"]]);
    assert.throws(() => f.downloads.start(f.event, url), /retiring/);
    const other = item();
    let prevented = 0;
    f.session.emit("will-download", { preventDefault: () => prevented++ }, other, {});
    assert.equal(prevented, 0);
    const late = item();
    f.session.emit("will-download", { preventDefault: () => prevented++ }, late, f.owner);
    assert.equal(prevented, 1);
    assert.equal(late.file, undefined);
    const next = await f.downloads.start(f.event, url);
    const transfer = item();
    f.session.emit("will-download", { preventDefault: () => prevented++ }, transfer, f.owner);
    assert.equal(transfer.file, next);
    assert.equal(clock.timers.size, 0);
    transfer.emit("done", {}, "completed");
    f.downloads.close();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(removed, ["/temporary/private-update"]);
    assert.equal(f.session.listenerCount("will-download"), 0);
});

test("retired starts retain a bounded late-event guard through close and release it on expiry", async () => {
    const clock = downloadClock();
    const f = fixture(undefined, {}, clock);
    await f.downloads.start(f.event, url);
    f.downloads.close();
    assert.equal(f.session.listenerCount("will-download"), 1);
    assert.equal(clock.timers.size, 1);
    clock.fire(60000);
    assert.equal(clock.timers.size, 0);
    assert.equal(f.session.listenerCount("will-download"), 0);
    assert.throws(() => f.downloads.start(f.event, url), /Invalid download request/);
});

test("a stale startup timeout cannot retire a newer request or cancel a completed installer", async () => {
    const clock = downloadClock();
    const f = fixture(undefined, {}, clock);
    await f.downloads.start(f.event, url);
    const oldTimer = [...clock.timers][0];
    const transfer = item();
    f.session.emit("will-download", {}, transfer, f.owner);
    transfer.emit("done", {}, "completed");
    await f.downloads.start(f.event, url);
    oldTimer.callback();
    assert.equal(transfer.cancelled, undefined);
    const next = item();
    f.session.emit("will-download", {}, next, f.owner);
    assert.ok(next.file);
    next.emit("done", {}, "completed");
    f.downloads.close();
    assert.equal(clock.timers.size, 0);
});
