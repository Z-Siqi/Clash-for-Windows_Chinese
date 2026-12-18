"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const yaml = require("../../main/node_modules/yaml");
const { createProfilesRepository } = require("../../main/src/shared/features/profiles/profiles-repository");

test("profile index replacement waits for an already-open snapshot reader instead of reporting Windows permission failure", async () => {
    const folder = path.resolve("virtual-profile-repository");
    const index = path.join(folder, "list.yml");
    const files = new Map([[index, "files: [{time: one.yml}]\nindex: -1\n"]]);
    let releaseRead, entered;
    const blocked = new Promise((resolve) => {
        releaseRead = resolve;
    });
    const reading = new Promise((resolve) => {
        entered = resolve;
    });
    let held = false,
        firstRead = true;
    const missing = () => Object.assign(Error("Virtual file missing"), { code: "ENOENT" });
    const stat = (file) => {
        if (!files.has(file)) throw missing();
        return {
            dev: 1n,
            ino: file === index ? 1n : 2n,
            isFile: () => true,
            isSymbolicLink: () => false,
            size: files.get(file).length
        };
    };
    const fileSystem = {
        lstatSync: stat,
        promises: {
            lstat: async (file) => stat(file),
            async readFile(file) {
                if (firstRead && file === index) {
                    firstRead = false;
                    held = true;
                    entered();
                    await blocked;
                    held = false;
                }
                return files.get(file);
            },
            async open(file, flags) {
                if (flags === "wx") files.set(file, "");
                return {
                    stat: async () => stat(file),
                    writeFile: async (content) => {
                        files.set(file, content);
                    },
                    sync: async () => {},
                    close: async () => {}
                };
            },
            async rename(from, to) {
                if (to === index && held)
                    throw Object.assign(Error("Windows reader owns the old directory entry"), { code: "EPERM" });
                files.set(to, files.get(from));
                files.delete(from);
            },
            async unlink(file) {
                if (!files.delete(file)) throw missing();
            }
        }
    };
    const repository = createProfilesRepository({ fs: fileSystem, path, yaml });
    const snapshot = repository.loadAsync(folder);
    await reading;
    let finished = false;
    const saving = repository.saveAsync(folder, { files: [{ time: "one.yml" }], index: 0 }).then(
        () => {
            finished = true;
            return true;
        },
        (error) => {
            finished = true;
            return error;
        }
    );
    await new Promise((resolve) => setImmediate(resolve));
    const wroteWhileReading = finished;
    releaseRead();
    assert.equal((await snapshot).index, -1);
    const result = await saving;
    assert.equal(wroteWhileReading, false, "an open index reader retains ordering before the replacement");
    assert.equal(result, true);
    assert.equal(yaml.parse(files.get(index)).index, 0);
    assert.equal(yaml.parse(files.get(path.join(folder, ".list.yml.valid"))).index, -1);
});
