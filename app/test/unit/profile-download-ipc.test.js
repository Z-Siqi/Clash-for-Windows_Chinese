"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { EventEmitter } = require("node:events");
const yaml = require("../../main/node_modules/yaml");
const { registerProfileDownloadIpc } = require("../../main/src/main/entry/register-profile-download-ipc");
const { createProfileDownloadClient } = require("../../main/src/renderer/core/native/profile-download-client");
const { ProfileDownloadCommit } = require("../../main/src/main/features/profiles/profile-download-commit");
const { createProfilesRepository } = require("../../main/src/shared/features/profiles/profiles-repository");
const {
    createProfileWorkerRuntime
} = require("../../main/src/workers/utility/features/profiles/profile-worker-runtime");

test("download commit rechecks the saved identity under the repository queue", async (t) => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-profile-commit-"));
    t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
    const profiles = createProfilesRepository({ fs, path, yaml });
    const commit = new ProfileDownloadCommit({ fs, path, profiles });
    const url = "https://example.test/shared";
    const a = { time: "a.yml", url };
    const b = { time: "b.yml", url };
    const request = { home: folder, url, headersString: "", language: 0, time: b.time };
    const target = path.join(folder, b.time);
    const response = {
        result: { success: true },
        mutations: [{ type: "CHANGE_PROFILE", payload: { profile: b } }],
        writes: [{ file: target, content: "updated" }],
        checks: [
            { file: target, expected: "original" },
            { file: path.join(folder, "b.base.yml"), expected: null },
            { file: path.join(folder, "b.change.yml"), expected: null }
        ]
    };
    await profiles.saveAsync(folder, { files: [b, a], index: 0 });
    fs.writeFileSync(target, "original");
    const result = await commit.commit(request, folder, "new.yml", response, () => true);
    assert.equal(result.result.targetIndex, 0);
    assert.equal(fs.readFileSync(target, "utf8"), "updated");
    await profiles.saveAsync(folder, { files: [a], index: 0 });
    await assert.rejects(
        commit.commit(request, folder, "new.yml", response, () => true),
        {
            code: "CFW_PROFILE_TARGET_CHANGED"
        }
    );
    await profiles.saveAsync(folder, { files: [{ ...b, url: "https://example.test/changed" }], index: 0 });
    await assert.rejects(
        commit.commit(request, folder, "new.yml", response, () => true),
        {
            code: "CFW_PROFILE_TARGET_CHANGED"
        }
    );
    await profiles.saveAsync(folder, { files: [b], index: 0 });
    await assert.rejects(
        commit.commit(request, folder, "new.yml", response, () => false),
        {
            code: "CFW_PROFILE_TARGET_CHANGED"
        }
    );
    assert.equal(fs.readFileSync(target, "utf8"), "updated");
    await assert.rejects(
        commit.commit(request, folder, "new.yml", response, () => true),
        {
            code: "CFW_PROFILE_TARGET_CHANGED"
        }
    );
});

test("profile download host authenticates frames and loads only saved parser policy and file roots", async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-profile-ipc-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const home = path.join(root, ".config", "clash");
    const folder = path.join(home, "profiles");
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(home, "config.yaml"), "mixed-port: 12345");
    fs.writeFileSync(
        path.join(home, "cfw-settings.yaml"),
        yaml.stringify({
            profileParsersText: "saved policy",
            profileDownloadExceptionsText: yaml.stringify({
                exceptions: [
                    { url: "https://example.test/profile", timeoutSeconds: 180, processingTimeoutSeconds: 600 }
                ]
            })
        })
    );
    fs.writeFileSync(path.join(folder, "list.yml"), "files: []\nindex: -1");
    const mainFrame = {};
    const webContents = { mainFrame };
    const handlers = {};
    let message;
    let kills = 0;
    let timeoutNext = false;
    let grantMode = "";
    const grants = [];
    const timers = [];
    const preparationFs = { ...fs };
    for (const method of ["realpathSync", "existsSync", "readFileSync", "statSync", "lstatSync", "openSync"]) {
        preparationFs[method] = () => {
            throw Error("Download preparation must use asynchronous filesystem IO");
        };
    }
    const worker = Object.assign(new EventEmitter(), {
        postMessage(value) {
            message = value;
            queueMicrotask(() =>
                worker.emit("message", {
                    type: "result",
                    ok: true,
                    value: {
                        result: { success: Boolean(grantMode) },
                        writes: [{ file: path.join(folder, value.profileTime), content: "proxies: []" }],
                        mutations: grantMode
                            ? [
                                  {
                                      type: "APPEND_PROFILE",
                                      payload: {
                                          profile: {
                                              time: grantMode === "valid" ? value.profileTime : "other.yml",
                                              url: value.url
                                          }
                                      }
                                  }
                              ]
                            : []
                    }
                })
            );
        },
        kill() {
            kills++;
        }
    });
    registerProfileDownloadIpc({
        ipcMain: {
            handle: (channel, callback) => {
                handlers[channel] = callback;
            },
            on: (channel, callback) => {
                handlers[channel] = callback;
            }
        },
        app: { getPath: (name) => (name === "home" || name === "temp" ? root : path.join(root, "app.exe")), once() {} },
        getMainWindow: () => ({ webContents }),
        fs: preparationFs,
        path,
        yaml,
        workerPath: "/fixed/profile-worker.js",
        authorizeDownload: async (_event, authorizedHome, authorizedFolder, time) =>
            grants.push({ home: authorizedHome, folder: authorizedFolder, time }),
        schedule(callback, delay) {
            const timer = { callback, delay };
            timers.push(timer);
            if (timeoutNext) {
                timeoutNext = false;
                queueMicrotask(callback);
            }
            return timer;
        },
        cancelTimer() {},
        forkWorker(file, args, options) {
            assert.equal(file, "/fixed/profile-worker.js");
            assert.deepEqual(args, []);
            assert.equal(options.stdio, "ignore");
            return worker;
        }
    });
    const event = { sender: webContents, senderFrame: mainFrame };
    const request = { id: 1, home, url: "https://example.test/profile", headersString: "" };
    assert.throws(() => handlers["profile-download"]({ ...event, senderFrame: {} }, request), /sender/);
    assert.throws(() => handlers["profile-download"](event, { ...request, home: root }), /home/);
    assert.throws(() => handlers["profile-download"](event, { ...request, url: "file:///arbitrary" }), /request/);
    await handlers["profile-download"](event, {
        ...request,
        settings: { profileParsersText: "renderer code" },
        profilesPath: root
    });
    assert.equal(message.app.settings.profileParsersText, "saved policy");
    assert.equal(message.app.profilesPath, folder);
    assert.equal(kills, 1);
    assert.equal(
        timers[0].delay,
        600000,
        "the host must use the saved URL exception, not the default two-minute deadline"
    );
    await handlers["profile-download"](event, {
        ...request,
        id: 2,
        url: "https://example.test/other",
        settings: { profileDownloadExceptionsText: "renderer override" }
    });
    assert.equal(timers[1].delay, 120000, "unlisted URLs cannot inherit a saved or renderer-supplied exception");
    timeoutNext = true;
    const timedOut = await handlers["profile-download"](event, { ...request, id: 3, language: 1 });
    assert.equal(timedOut.result.success, false);
    assert.match(timedOut.result.message, /Settings.*Security.*Subscription Download Exceptions/);
    assert.deepEqual(timedOut.mutations, []);
    assert.equal(kills, 3);
    grantMode = "forged";
    await assert.rejects(handlers["profile-download"](event, { ...request, id: 4 }));
    assert.deepEqual(grants, []);
    grantMode = "valid";
    await handlers["profile-download"](event, { ...request, id: 5 });
    assert.deepEqual(grants, [{ home, folder, time: message.profileTime }]);
    assert.match(message.profileTime, /^\d{13}-[a-f\d-]+\.yml$/);
    fs.writeFileSync(path.join(folder, "list.yml"), yaml.stringify({ files: [{ time: "../outside.yml" }], index: 0 }));
    await assert.rejects(handlers["profile-download"](event, request), { code: "CFW_PROFILES_INVALID" });
    assert.equal(kills, 5, "invalid saved metadata cannot start a worker");
});

test("download results target current profile identity when renderer indices change", async () => {
    const commits = [];
    const store = {
        state: {
            app: {
                clashPath: "home",
                profiles: {
                    files: [
                        { time: "two.yml", url: "other" },
                        { time: "one.yml", url: "target" }
                    ]
                }
            }
        },
        async dispatch(type, payload) {
            commits.push({ type, payload });
        }
    };
    const client = createProfileDownloadClient({
        store,
        getLanguage: () => 0,
        ipcRenderer: {
            async invoke() {
                return {
                    result: { success: true, targetIndex: 0 },
                    mutations: [
                        { type: "CHANGE_PROFILE", payload: { index: 0, profile: { time: "one.yml", url: "target" } } }
                    ]
                };
            }
        }
    });
    const result = await client.downloadProfile({ url: "target", time: "one.yml" });
    assert.equal(commits[0].type, "PATCH_PROFILE");
    assert.equal(commits[0].payload.time, "one.yml");
    assert.equal(result.targetIndex, 1);
});

test("download failures expose localized safe messages and distinguish a deliberate cancellation", async () => {
    for (const language of [0, 1]) {
        const client = createProfileDownloadClient({
            getLanguage: () => language,
            store: { state: { app: { clashPath: "fixture", profiles: { files: [] } } } },
            ipcRenderer: {
                invoke: async () => {
                    throw Object.assign(Error("private diagnostic"), { code: "CFW_PROFILES_WRITE_PERMISSION" });
                }
            }
        });
        const result = await client.downloadProfile({ url: "https://example.invalid/profile" });
        assert.equal(result.code, "CFW_PROFILES_WRITE_PERMISSION");
        assert.match(result.message, language === 0 ? /无法下载或保存/ : /could not be downloaded or saved/);
        assert.doesNotMatch(result.message, /private diagnostic/);
        const cancelled = await client.downloadProfile({
            url: "https://example.invalid/profile",
            cancelToken: { promise: Promise.resolve() }
        });
        assert.equal(cancelled.cancelled, true);
    }
});

test("profile worker uses parser policy from the host snapshot and produces portable update results", async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-profile-worker-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    let handler;
    const messages = [];
    let parseCalls = 0;
    createProfileWorkerRuntime({
        parentPort: {
            on(_channel, callback) {
                handler = callback;
            },
            postMessage: (value) => messages.push(value)
        },
        createLanguage: () => ({}),
        parserDependencies: {
            fs,
            path,
            yaml,
            axios: { get: async () => ({ status: 200, headers: {}, data: "proxies: []" }) },
            Console: class {},
            compileScript: (code) => {
                assert.match(code, /saved code/);
                return {
                    parse: async (content) => {
                        parseCalls++;
                        return content;
                    }
                };
            },
            parseContentDisposition: () => ({}),
            createProfileTime: () => "fixed.yml"
        }
    });
    await handler({
        data: {
            type: "download",
            url: "https://example.test/profile",
            headersString: "",
            logPath: path.join(root, "parser.log"),
            app: {
                clashPath: root,
                profilesPath: root,
                profiles: { files: [] },
                confData: {},
                settings: {
                    profileParsersText: yaml.stringify({
                        parsers: [{ url: "https://example.test/profile", code: "saved code" }]
                    })
                }
            }
        }
    });
    assert.equal(parseCalls, 1);
    assert.equal(messages[0].value.result.success, true);
    assert.equal(messages[0].value.mutations[0].type, "APPEND_PROFILE");
    assert.deepEqual(messages[0].value.writes, [{ file: path.join(root, "fixed.yml"), content: "proxies: []" }]);
    assert.equal(fs.existsSync(path.join(root, "fixed.yml")), false);
});

test("bulk downloads queue behind four active workers and queued cancellation does not launch a worker", async () => {
    const pending = [];
    let active = 0;
    let peak = 0;
    let calls = 0;
    const client = createProfileDownloadClient({
        store: { state: { app: { clashPath: "home", profiles: { files: [] } } } },
        getLanguage: () => 0,
        ipcRenderer: {
            invoke() {
                calls++;
                active++;
                peak = Math.max(peak, active);
                return new Promise((resolve) =>
                    pending.push(() => {
                        active--;
                        resolve({ result: { success: false }, mutations: [] });
                    })
                );
            },
            send() {
                throw new Error("Queued cancellation must not send a worker request");
            }
        }
    });
    const downloads = Array.from({ length: 4 }, () => client.downloadProfile({ url: "https://example.test/profile" }));
    downloads.push(
        client.downloadProfile({ url: "https://example.test/cancelled", cancelToken: { promise: Promise.resolve() } })
    );
    downloads.push(client.downloadProfile({ url: "https://example.test/queued" }));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 4);
    pending.splice(0).forEach((finish) => finish());
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 5);
    pending.splice(0).forEach((finish) => finish());
    assert.equal((await Promise.all(downloads))[4].success, false);
    assert.equal(peak, 4);
});

test("failed atomic profile replacement retains old content and publishes no metadata", async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-profile-atomic-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    fs.writeFileSync(path.join(root, "existing.yml"), "old profile");
    let handler;
    let result;
    createProfileWorkerRuntime({
        parentPort: {
            on(_channel, callback) {
                handler = callback;
            },
            postMessage: (message) => {
                result = message;
            }
        },
        createLanguage: () => ({ downloadProfile: () => "Download", failedWithError: () => "Failed" }),
        parserDependencies: {
            fs: {
                ...fs,
                promises: {
                    ...fs.promises,
                    async rename() {
                        throw new Error("Simulated rename failure");
                    }
                }
            },
            path,
            yaml,
            axios: { get: async () => ({ status: 200, data: "new profile", headers: {} }) },
            Console: class {},
            parseContentDisposition: () => ({})
        }
    });
    await handler({
        data: {
            type: "download",
            url: "https://example.test/profile",
            headersString: "",
            logPath: path.join(root, "parser.log"),
            app: {
                clashPath: root,
                profilesPath: root,
                profiles: { files: [{ time: "existing.yml", url: "https://example.test/profile" }] },
                confData: {},
                settings: {}
            }
        }
    });
    assert.equal(result.value.result.success, false);
    assert.deepEqual(result.value.mutations, []);
    assert.equal(fs.readFileSync(path.join(root, "existing.yml"), "utf8"), "old profile");
    assert.equal(
        fs.readdirSync(root).some((name) => name.endsWith(".tmp")),
        false
    );
});

test("download mutations never match unrelated local files by an absent URL", async () => {
    const commits = [];
    const client = createProfileDownloadClient({
        getLanguage: () => 0,
        store: {
            state: { app: { clashPath: "fixture", profiles: { files: [{ time: "local.yml", name: "local" }] } } },
            async dispatch(type, payload) {
                commits.push({ type, payload });
            }
        },
        ipcRenderer: {
            async invoke() {
                return {
                    result: { success: true },
                    mutations: [{ type: "APPEND_PROFILE", payload: { profile: { time: "new.yml", name: "new" } } }]
                };
            }
        }
    });
    await client.downloadProfile({ url: "https://example.invalid/new" });
    assert.equal(commits[0].type, "ACCEPT_DOWNLOADED_PROFILE");
});

test("download queues a filename patch and preserves unrelated edits", async () => {
    const files = [
        { time: "one.yml", url: "target", name: "new name" },
        { time: "two.yml", url: "other" }
    ];
    const commits = [];
    const client = createProfileDownloadClient({
        getLanguage: () => 0,
        store: {
            state: { app: { clashPath: "fixture", profiles: { files } } },
            async dispatch(type, payload) {
                commits.push({ type, payload });
                files.reverse();
                const target = files.find((p) => p.time === payload.time);
                Object.assign(target, payload.patch);
            }
        },
        ipcRenderer: {
            async invoke() {
                return {
                    result: { success: true },
                    mutations: [
                        {
                            type: "CHANGE_PROFILE",
                            payload: {
                                index: 0,
                                profile: { time: "one.yml", url: "target", name: "old name", homeWeb: "updated" }
                            }
                        }
                    ]
                };
            }
        }
    });
    const result = await client.downloadProfile({ url: "target" });
    assert.deepEqual(commits[0], {
        type: "PATCH_PROFILE",
        payload: { time: "one.yml", patch: { homeWeb: "updated" } }
    });
    assert.equal(files[1].name, "new name");
    assert.equal(files[1].homeWeb, "updated");
    assert.equal(result.targetIndex, 1);
});
