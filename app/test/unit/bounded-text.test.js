"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { readBoundedTextAsync, BoundedTextReader } = require("../../main/src/main/core/storage/read-bounded-text");

test("asynchronous bounded reads retain descriptor growth checks and always close the owned handle", async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-bounded-async-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const file = path.join(root, "file.txt");
    fs.writeFileSync(file, "small");
    assert.equal(await readBoundedTextAsync({ fs, file, maxBytes: 8 }), "small");
    let closed = false;
    const growing = {
        ...fs,
        promises: {
            ...fs.promises,
            open: async (...args) => {
                const handle = await fs.promises.open(...args);
                return {
                    stat: async () => {
                        const stat = await handle.stat();
                        await fs.promises.appendFile(file, "now oversized");
                        return stat;
                    },
                    read: (...options) => handle.read(...options),
                    close: async () => {
                        closed = true;
                        await handle.close();
                    }
                };
            }
        }
    };
    await assert.rejects(readBoundedTextAsync({ fs: growing, file, maxBytes: 8 }), /grew/);
    assert.equal(closed, true);
    await assert.rejects(readBoundedTextAsync({ fs, file, maxBytes: 8 }), /oversized/);
    for (const maxBytes of [-1, NaN, 1.5])
        assert.throws(() => new BoundedTextReader({ fs, maxBytes }), /Invalid text file size limit/);
});

test("asynchronous bounded reads refuse final POSIX symlinks", { skip: process.platform === "win32" }, async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-bounded-async-link-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const file = path.join(root, "file"),
        link = path.join(root, "link");
    fs.writeFileSync(file, "content");
    fs.symlinkSync(file, link);
    await assert.rejects(readBoundedTextAsync({ fs, file: link }), /ELOOP/);
});
