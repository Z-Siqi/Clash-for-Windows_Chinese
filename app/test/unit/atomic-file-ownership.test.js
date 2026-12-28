"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { AtomicFile } = require("../../main/src/shared/core/storage/atomic-file");

test("a linked cleanup warning cannot mask a publication error or silently change legacy callers", async (t) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-atomic-link-"));
    t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    const publish = Error("link failed");
    const cleanup = Error("cleanup refused");
    let warnings = 0;
    let unlinks = 0;
    const write = new AtomicFile({
        path,
        fs: {
            promises: {
                ...fs.promises,
                async link(from, to) {
                    if (path.basename(to) === "failed") throw publish;
                    return fs.promises.link(from, to);
                },
                async unlink() {
                    unlinks++;
                    throw cleanup;
                }
            }
        }
    });
    const failed = path.join(folder, "failed");
    const file = path.join(folder, "created");
    await assert.rejects(
        write.writeAsync({
            file: failed,
            content: "first",
            createOnly: true,
            onLinkedCleanupFailure: () => warnings++
        }),
        (error) => error === publish
    );
    await assert.rejects(write.writeAsync({ file, content: "second", createOnly: true }), (error) => error === cleanup);
    assert.equal(fs.existsSync(failed), false);
    assert.equal(fs.readFileSync(file, "utf8"), "second");
    assert.deepEqual([warnings, unlinks], [0, 2]);
});

test("atomic writes preserve a temporary file they failed to create", async (t) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-atomic-"));
    t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    const file = path.join(folder, "list.yml");
    const temporary = path.join(folder, ".collision.tmp");
    fs.writeFileSync(file, "original");
    fs.writeFileSync(temporary, "unrelated");
    class CollidingAtomicFile extends AtomicFile {
        temporary() {
            return temporary;
        }
    }
    const writer = new CollidingAtomicFile({ fs, path });
    await assert.rejects(() => writer.writeAsync({ file, content: "new" }), { code: "EEXIST" });
    assert.equal(fs.readFileSync(file, "utf8"), "original");
    assert.equal(fs.readFileSync(temporary, "utf8"), "unrelated");
});

test("atomic writes attempt cleanup after repeated close failures and retain the first error", async (t) => {
    const folder = await fs.promises.mkdtemp(path.join(os.tmpdir(), "cfw-atomic-close-"));
    t.after(() => fs.promises.rm(folder, { recursive: true, force: true }));
    const file = path.join(folder, "list.yml");
    const first = Error("first close failed");
    let closes = 0;
    const fileSystem = {
        ...fs,
        promises: {
            ...fs.promises,
            async open(...args) {
                const handle = await fs.promises.open(...args);
                if (args[1] !== "wx") return handle;
                return {
                    stat: (...args) => handle.stat(...args),
                    writeFile: (...values) => handle.writeFile(...values),
                    sync: () => handle.sync(),
                    async close() {
                        if (++closes === 1) throw first;
                        await handle.close();
                        throw Error("second close failed");
                    }
                };
            }
        }
    };
    await assert.rejects(
        new AtomicFile({ fs: fileSystem, path }).writeAsync({ file, content: "new" }),
        (error) => error === first
    );
    assert.equal(closes, 2);
    assert.deepEqual(await fs.promises.readdir(folder), []);
});

test("a replaced temporary is neither renamed nor removed", async (t) => {
    const folder = await fs.promises.mkdtemp(path.join(os.tmpdir(), "cfw-atomic-replaced-"));
    t.after(() => fs.promises.rm(folder, { recursive: true, force: true }));
    const file = path.join(folder, "list.yml");
    let temporary;
    const fileSystem = {
        ...fs,
        promises: {
            ...fs.promises,
            async open(...args) {
                const handle = await fs.promises.open(...args);
                if (args[1] !== "wx") return handle;
                temporary = args[0];
                return {
                    stat: (...args) => handle.stat(...args),
                    writeFile: (...values) => handle.writeFile(...values),
                    sync: () => handle.sync(),
                    async close() {
                        await handle.close();
                        // Keep the original inode alive so it cannot be reused immediately.
                        await fs.promises.rename(temporary, temporary + ".original");
                        await fs.promises.writeFile(temporary, "other owner");
                    }
                };
            }
        }
    };
    await assert.rejects(new AtomicFile({ fs: fileSystem, path }).writeAsync({ file, content: "new" }), {
        code: "CFW_ATOMIC_TEMP_CHANGED"
    });
    assert.equal(await fs.promises.readFile(temporary, "utf8"), "other owner");
    await assert.rejects(fs.promises.stat(file), { code: "ENOENT" });
});
