"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { EventEmitter } = require("node:events");
const yaml = require("../../main/node_modules/yaml");
const lodash = require("../../main/node_modules/lodash");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { createProfilesRepository } = require("../../main/src/shared/features/profiles/profiles-repository");
const { registerProfileDownloadIpc } = require("../../main/src/main/entry/register-profile-download-ipc");
const { ProfileWorkerRuntime } = require("../../main/src/workers/utility/features/profiles/profile-worker-runtime");

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

test("worker plans commit only to the current authorized subscription", { timeout: 15000 }, async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-worker-commit-"));
    const home = path.join(root, ".config", "clash");
    const folder = path.join(home, "profiles");
    const temporary = path.join(root, "temp");
    fs.mkdirSync(folder, { recursive: true });
    fs.mkdirSync(temporary);
    fs.writeFileSync(path.join(home, "config.yaml"), "mixed-port: 7890");
    fs.writeFileSync(path.join(home, "cfw-settings.yaml"), "{}");
    const url = "https://example.test/shared";
    const a = { time: "a.yml", url, name: "A" };
    const b = { time: "b.yml", url, name: "B" };
    const aFile = path.join(folder, a.time);
    const bFile = path.join(folder, b.time);
    fs.writeFileSync(aFile, "original A");
    fs.writeFileSync(bFile, "original B");
    const profiles = createProfilesRepository({ fs, path, yaml });
    await profiles.saveAsync(folder, { files: [a, b], index: 0 });
    const gates = new Map();
    const latePlan = deferred();
    const handlers = {};
    const owner = Object.assign(new EventEmitter(), { mainFrame: {} });
    const event = { sender: owner, senderFrame: owner.mainFrame };
    function gate(name) {
        const entry = { started: deferred(), release: deferred() };
        gates.set(name, entry);
        return entry;
    }
    const registration = registerProfileDownloadIpc({
        ipcMain: {
            handle: (channel, handler) => {
                handlers[channel] = handler;
            },
            on: (channel, handler) => {
                handlers[channel] = handler;
            }
        },
        app: {
            getPath: (name) => (name === "home" ? root : name === "temp" ? temporary : path.join(root, "app.exe")),
            once() {}
        },
        getMainWindow: () => ({ webContents: owner }),
        fs,
        path,
        yaml,
        profilesRepository: profiles,
        workerPath: "in-process",
        forkWorker() {
            const worker = new EventEmitter();
            worker.kill = () => {}; // Deliberately allow late messages from a retired worker.
            worker.postMessage = (message) => {
                const runtime = new ProfileWorkerRuntime({
                    parentPort: {
                        on() {},
                        postMessage(output) {
                            if (output.type === "result" && output.ok) {
                                if (output.value.writes.some((write) => write.content === "updated cancelled"))
                                    latePlan.resolve();
                                // Worker completion alone never replaces either profile.
                                assert.equal(fs.readFileSync(aFile, "utf8"), "original A");
                            }
                            worker.emit("message", output);
                        }
                    },
                    createLanguage: createTranslator,
                    parserDependencies: {
                        fs,
                        path,
                        yaml,
                        Console: require("node:console").Console,
                        cloneDeep: lodash.cloneDeep,
                        reduce: lodash.reduce,
                        shuffle: lodash.shuffle,
                        compileScript() {
                            throw Error("Unexpected script");
                        },
                        diff3Merge: require("../../main/node_modules/node-diff3").merge,
                        parseContentDisposition: require("../../main/node_modules/content-disposition").parse,
                        HttpsProxyAgent: require("../../main/node_modules/hpagent").HttpsProxyAgent,
                        axios: {
                            async get(_url, options) {
                                const name = options.headers["X-Request"];
                                const entry = gates.get(name);
                                assert.ok(entry);
                                entry.started.resolve();
                                await entry.release.promise;
                                return {
                                    status: name === "http-error" ? 404 : 200,
                                    data: "updated " + name,
                                    headers: {}
                                };
                            }
                        }
                    }
                });
                void runtime.receive(message);
            };
            return worker;
        }
    });
    t.after(async () => {
        await registration.dispose();
        fs.rmSync(root, { recursive: true, force: true });
    });
    const start = (id, name) =>
        handlers["profile-download"](event, {
            id,
            home,
            url,
            time: b.time,
            headersString: "X-Request: " + name
        });

    const failed = gate("http-error");
    const rejected = start(21, "http-error");
    await failed.started.promise;
    failed.release.resolve();
    const failure = await rejected;
    assert.equal(failure.result.success, false);
    assert.ok(!JSON.stringify(failure).includes(url));
    assert.equal(failure.result.httpStatus, 404);
    assert.ok(failure.result.message.includes("404"));
    assert.deepEqual(failure.mutations, []);
    assert.equal(fs.readFileSync(bFile, "utf8"), "original B");
    assert.deepEqual((await profiles.loadAsync(folder)).files, [a, b]);
    assert.ok(!fs.readdirSync(folder).some((name) => /\.(base|change)\.yml$/.test(name)));

    const first = gate("first");
    const firstTask = start(1, "first");
    const firstRejected = assert.rejects(firstTask, { code: "CFW_PROFILE_TARGET_CHANGED" });
    await first.started.promise;
    const second = gate("second");
    const secondTask = start(2, "second");
    await second.started.promise;
    assert.equal(fs.readFileSync(bFile, "utf8"), "original B");
    second.release.resolve();
    const accepted = await secondTask;
    assert.equal(accepted.result.success, true);
    assert.equal(accepted.mutations[0].payload.profile.time, b.time);
    assert.equal("checks" in accepted, false);
    assert.equal("writes" in accepted, false);
    assert.equal(fs.readFileSync(bFile, "utf8"), "updated second");
    first.release.resolve();
    await firstRejected;
    assert.equal(fs.readFileSync(bFile, "utf8"), "updated second");

    const changed = gate("changed");
    const changedTask = start(3, "changed");
    const changedRejected = assert.rejects(changedTask, { code: "CFW_PROFILE_TARGET_CHANGED" });
    await changed.started.promise;
    await profiles.saveAsync(folder, { files: [a, { ...b, url: "https://example.test/changed" }], index: 0 });
    changed.release.resolve();
    await changedRejected;
    assert.equal(fs.readFileSync(bFile, "utf8"), "updated second");
    await profiles.saveAsync(folder, { files: [a, b], index: 0 });

    const edited = gate("edited");
    const editedTask = start(5, "edited");
    const editedRejected = assert.rejects(editedTask, { code: "CFW_PROFILE_TARGET_CHANGED" });
    await edited.started.promise;
    fs.writeFileSync(path.join(folder, "b.change.yml"), "user edit");
    edited.release.resolve();
    await editedRejected;
    assert.equal(fs.readFileSync(bFile, "utf8"), "updated second");
    assert.equal(fs.readFileSync(path.join(folder, "b.change.yml"), "utf8"), "user edit");

    const cancelled = gate("cancelled");
    const cancelledTask = start(4, "cancelled");
    const cancelledRejected = assert.rejects(cancelledTask);
    await cancelled.started.promise;
    handlers["profile-download-cancel"](event, 4);
    await cancelledRejected;
    cancelled.release.resolve();
    // The late worker may finish, but its plan has no path to the commit owner.
    await latePlan.promise;
    assert.equal(fs.readFileSync(aFile, "utf8"), "original A");
    assert.equal(fs.readFileSync(bFile, "utf8"), "updated second");
});
