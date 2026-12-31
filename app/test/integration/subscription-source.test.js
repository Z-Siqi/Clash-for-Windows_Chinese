"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const http = require("node:http");
const { randomUUID, createHash } = require("node:crypto");
const { AsyncLocalStorage } = require("node:async_hooks");
const { EventEmitter } = require("node:events");
const axios = require("../../main/node_modules/axios/dist/node/axios.cjs");
const yaml = require("../../main/node_modules/yaml");
const { buildStore } = require("../fixtures/renderer-store");
const { profilePage } = require("../fixtures/profile-pages");
const { homePage, homePageDependencies } = require("../fixtures/home-page");
const { refreshProfile, verifyProfileSource } = require("../../main/src/renderer/entry/refresh-profile");
const { ProfilePreparation } = require("../../main/src/renderer/features/profiles/prepare-profile");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { profileRefreshTarget } = require("../../main/src/shared/core/network/profile-refresh-state");
const { createHomeProfileUpdater } = require("../../main/src/renderer/features/home/profile-update-adapter");
const { createHomeDesktopSession } = require("../../main/src/renderer/features/home/desktop-session-adapter");
const { createProfileDownloadClient } = require("../../main/src/renderer/core/native/profile-download-client");
const { registerProfileDownloadIpc } = require("../../main/src/main/entry/register-profile-download-ipc");
const { registerRepositoryIpc } = require("../../main/src/main/entry/register-repository-ipc");
const { createRepositoryClients } = require("../../main/src/renderer/core/native/repository-client");
const { createIpcTransport } = require("../../main/src/renderer/core/native/ipc-transport");
const { ProfileFileMonitor } = require("../../main/src/renderer/features/profiles/profile-file-monitor");
const { ProfileDocumentSession } = require("../../main/src/renderer/features/profiles/profile-document-session");
const { ProfileDownloadPlanner } = require("../../main/src/workers/utility/features/profiles/profile-download-plan");

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

// Run the real HTTP planner, host commit queue and renderer store. Only the
// process transport and core reload are replaced. No real account is used.
async function subscription(
    t,
    entry,
    status = 200,
    beforeHost = false,
    observe = false,
    replacement,
    fault,
    { dropEditorId = false, afterLoad } = {}
) {
    t.signal.throwIfAborted();
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-subscription-"));
    const home = path.join(root, "data"),
        folder = path.join(home, "profiles"),
        time = "one.yml";
    const target = path.join(folder, time),
        list = path.join(folder, "list.yml");
    const marker = randomUUID(),
        next = randomUUID(),
        headers = "X-Fixture: " + marker;
    const second = deferred(),
        allowSecond = deferred(),
        arrival = deferred(),
        release = deferred(),
        observations = [],
        messages = [],
        reloads = [];
    const currentWrite = deferred(),
        editorEvent = deferred(),
        downloadEvent = deferred(),
        submitted = deferred(),
        accept = deferred(),
        staged = deferred(),
        forward = deferred();
    let externalEvent = deferred();
    const firstExternal = fault === "externalFirst" || fault === "externalFirstSlow";
    const separate = fault === "separateAgain" || fault === "nativeSeparate";
    const externalPair = separate || fault === "touchAgain" || fault === "replaceAgain";
    const deliveries = [];
    const nativeBatch = fault === "nativeSeparate" ? new AsyncLocalStorage() : undefined;
    const scheduled = [],
        expectedWrites = [];
    let publishEvent, editId;
    // A setup event can otherwise fire the debounce while the replacement
    // is already on disk but its own notification is still in transit.
    let firstBurst = externalPair ? [] : undefined;
    function startFirstBurst(minimum) {
        assert.ok(firstBurst.length >= minimum);
        for (const schedule of firstBurst) schedule();
        firstBurst = undefined;
    }
    const unmarked = fault === "unmarked" || fault === "unmarkedSame" || fault === "unmarkedSlow";
    const expected = createHash("sha256").update(headers).digest("hex");
    let receiptDigest,
        workerStarts = 0,
        compared = false,
        forwarded = false;
    const server = http.createServer(async (request, response) => {
        forwarded ||= JSON.stringify(request.headers).includes(expected) || request.url.includes(expected);
        observations.push({
            original: request.headers["x-fixture"] === marker,
            absent: request.headers["x-fixture"] === undefined
        });
        arrival.resolve();
        await release.promise;
        if (observations.length === 2 && fault === "saveStaged") {
            second.resolve();
            await allowSecond.promise;
        }
        const version = observations.length;
        response.writeHead(status, {
            "profile-web-page-url": "https://example.invalid/home" + (replacement ? version : ""),
            "subscription-userinfo": "download=" + version
        });
        response.end(
            replacement === "different" && version > 1 ? "rules: ['MATCH,DIRECT']\n" : "rules: ['MATCH,REJECT']\n"
        );
    });
    // Cancellation can run the test hooks while the first list read is still pending.
    let repositories, registration, monitor;
    t.after(async () => {
        release.resolve();
        allowSecond.resolve();
        forward.resolve();
        accept.resolve();
        monitor?.dispose();
        const closed = new Promise((done) => server.close(done));
        server.closeAllConnections();
        const results = await Promise.allSettled([closed, registration?.dispose(), repositories?.closeWatchers()]);
        fs.rmSync(root, { recursive: true, force: true });
        for (const result of results) if (result.status === "rejected") throw result.reason;
    });
    await new Promise((done) => server.listen(0, "127.0.0.1", done));
    t.signal.throwIfAborted();
    const url = `http://127.0.0.1:${server.address().port}/source`;
    fs.mkdirSync(folder, { recursive: true });
    fs.writeFileSync(path.join(home, "config.yaml"), "{}");
    fs.writeFileSync(path.join(home, "cfw-settings.yaml"), "{}");
    fs.writeFileSync(list, yaml.stringify({ index: 0, files: [{ time, url, headers, interval: 1, name: "one" }] }));
    fs.writeFileSync(target, "rules: ['MATCH,DIRECT']\n");
    function external(kind) {
        const latest = yaml.parse(fs.readFileSync(list, "utf8"));
        if (kind === "metadata") Object.assign(latest.files[0], { homeWeb: "external", subInfo: { download: 9 } });
        if (kind === "name") latest.files[0].name = "external";
        if (kind === "url") latest.files[0].url = "https://example.invalid/other";
        if (kind === "other") latest.files.push({ time: "two.yml", name: "external" });
        fs.writeFileSync(list, yaml.stringify(latest));
    }
    const handlers = {},
        owner = Object.assign(new EventEmitter(), { mainFrame: {} });
    const event = { sender: owner, senderFrame: owner.mainFrame };
    const labels = createTranslator(1);
    const host = {
        ipcMain: {
            handle: (channel, handler) => {
                handlers[channel] = handler;
            },
            on: (channel, handler) => {
                handlers[channel] = handler;
            }
        },
        app: { getPath: (name) => (name === "exe" ? path.join(root, "app.exe") : root), once() {} },
        getMainWindow: () => ({ webContents: owner }),
        fs: {
            ...fs,
            promises: {
                ...fs.promises,
                async lstat(file, options) {
                    const stat = await fs.promises.lstat(file, options);
                    if (fault === "lateStat" && file === target && options?.bigint && observations.length === 1) {
                        staged.resolve();
                        await forward.promise;
                        throw Error("stale native result");
                    }
                    return stat;
                },
                async rename(from, to) {
                    if (path.basename(to) === ".list.yml.valid" && fault === "during") external("other");
                    if (to === list && ["refused", "grantSame"].includes(fault)) throw Error("fixture write refused");
                    if (to === target) externalEvent = deferred();
                    await fs.promises.rename(from, to);
                    if (firstExternal && to === target) {
                        // A second native watcher cannot guarantee this order.
                        // Replace the published bytes before the editor receives its receipt.
                        assert.match(fs.readFileSync(target, "utf8"), /MATCH,REJECT/);
                        externalEvent = deferred();
                        fs.writeFileSync(target, "rules: ['MATCH,EXTERNAL']\n");
                    }
                }
            }
        },
        path,
        yaml,
        uuid: randomUUID
    };
    // Test an exact sequence at the native boundary. A real rename can produce
    // several signals in different debounce windows (covered by nativeSeparate).
    if (fault === "separateAgain") {
        host.fs.watch = (directory, onChange) => {
            assert.equal(fs.realpathSync(directory), fs.realpathSync(folder));
            const handle = new EventEmitter();
            publishEvent = () => onChange("rename", time);
            return Object.assign(handle, { close: () => handle.emit("close") });
        };
    }
    repositories = registerRepositoryIpc(host);
    const listener = new EventEmitter();
    const delayedEditorEvents = [];
    const afterReply = fault === "lateExternal" || fault === "lateSame";
    let changed, editDone;
    owner.isDestroyed = () => false;
    owner.send = (channel, ...args) => {
        const editor = typeof args[1] === "number";
        const external = args[1] === undefined || args[1] === "replaced-edit";
        if ((dropEditorId || unmarked || fault === "beforeSave") && editor) return;
        const deliver = () => {
            const previous = changed;
            listener.emit(channel, {}, ...structuredClone(args));
            // Only a notification queued by the live monitor proves delivery.
            if (args[0] !== time || changed === previous) return;
            if (separate) deliveries.push(args.slice(1));
            if (args[1] === "download") {
                downloadEvent.resolve();
                if (observations.length === 2) currentWrite.resolve();
            } else if (editor) editorEvent.resolve();
            else if (external) externalEvent.resolve();
        };
        if (afterReply && external && !editDone) {
            delayedEditorEvents.push(deliver);
            externalEvent.resolve();
        } else if (fault === "normal" && editor && !editDone) delayedEditorEvents.push(deliver);
        else deliver();
    };
    listener.invoke = async (channel, operation, request) => {
        if (operation === "write-profile" && fault === "beforeSave") {
            staged.resolve();
            await forward.promise;
        }
        if (operation === "save" && fault === "queued") external("other");
        const result = await handlers[channel](event, operation, structuredClone(request));
        if (
            operation === "write-profile" &&
            (unmarked ||
                externalPair ||
                afterReply ||
                ["watchFirst", "retiredEditor", "externalEdit", "sameEdit"].includes(fault))
        ) {
            editId = request.editId;
            staged.resolve();
            await forward.promise;
        }
        if (operation === "save" && fault === "saveStaged" && observations.length === 1) {
            staged.resolve();
            await forward.promise;
        }
        if (operation === "save" && fault === "lost") throw Error("fixture reply lost");
        return structuredClone(result);
    };
    const { profiles } = createRepositoryClients({ getHome: () => home, ipcRenderer: createIpcTransport(listener) });
    const { store } = buildStore({ home, profilesRepository: profiles });
    store.commit("SET_PROFILES_PATH", { path: folder });
    await store.dispatch("LOAD_PROFILES");
    if (afterLoad) await afterLoad(folder, host.ipcMain);
    t.signal.throwIfAborted();
    registration = registerProfileDownloadIpc({
        ...host,
        profilesRepository: repositories?.profiles,
        captureWatcher: repositories?.captureWatcher,
        async authorizeDownload(...args) {
            if (fault === "grantSame" || fault === "grantChanged") {
                const destination = path.join(folder, args[3]);
                assert.equal(path.dirname(destination), folder);
                const own = path.join(folder, "replacement-fixture.tmp");
                fs.writeFileSync(own, fault === "grantSame" ? fs.readFileSync(destination) : "fixture-replaced", {
                    flag: "wx"
                });
                fs.renameSync(own, destination);
            }
            return repositories.authorizeDownload(...args);
        },
        workerPath: "in-process",
        forkWorker() {
            workerStarts++;
            const worker = new EventEmitter();
            worker.kill = () => {};
            worker.postMessage = async (message) => {
                forwarded ||= JSON.stringify(message).includes(expected);
                const planner = new ProfileDownloadPlanner({
                    store: { state: { app: message.app }, dispatch: async () => message.logPath, commit() {} },
                    axios: axios.create({ proxy: false }),
                    fs,
                    path,
                    yaml,
                    Console: require("node:console").Console,
                    HttpsProxyAgent: require("../../main/node_modules/hpagent").HttpsProxyAgent,
                    parseContentDisposition: () => null,
                    createProfileTime: () => message.profileTime,
                    getLanguage: () => labels
                });
                const value = await planner.downloadProfile(message);
                worker.emit("message", { type: "result", ok: true, value });
            };
            return worker;
        }
    });
    const { downloadProfile } = createProfileDownloadClient({
        store,
        discardDownload: profiles.discardDownload,
        getLanguage: () => 1,
        ipcRenderer: {
            invoke: async (channel, request) => {
                compared = request.headersDigest === expected;
                if (fault === "lostBeforeHost") throw Error("transport interrupted");
                if (beforeHost === true) {
                    staged.resolve();
                    await forward.promise;
                }
                const result = await handlers[channel](event, request);
                if (fault === "downloadLost") throw Error("fixture download reply lost");
                receiptDigest = result.sourceDigest;
                if (beforeHost === "afterWrite" && observations.length === 1) {
                    staged.resolve();
                    await forward.promise;
                }
                return structuredClone(result);
            },
            send: (channel, id) => handlers[channel](event, id)
        }
    });
    const model = {
        get profiles() {
            return store.state.app.profiles;
        },
        profilesPath: folder,
        failedProfileTimes: [],
        profileUpdateFailed: {},
        profileActivation: { directory: folder, runningTime: time, phase: "applied" },
        refreshProfile: async ({ candidate }) => {
            reloads.push(candidate.time);
            return { success: true };
        }
    };
    const page = profilePage({ store, parent: model, downloadProfile, dialogs: messages, profileFiles: profiles });
    const switchProfile = page.switchProfile;
    page.switchProfile = async (index) => {
        reloads.push(page.profiles[index].time);
        return true;
    };
    page.$alert = ({ content }) => messages.push(content);
    page.patchProfile = (payload) => store.dispatch("PATCH_PROFILE", payload);
    const update = createHomeProfileUpdater(model, {
        schedule: { expired: () => true },
        profileFiles: { modificationTimes: async () => ({ [time]: new Date(0) }) },
        downloadProfile,
        getLanguage: () => labels,
        reportFailure: (cause) => messages.push(cause)
    });
    const desktop = createHomeDesktopSession(
        model,
        homePageDependencies({
            getLanguage: () => labels,
            notify: (_title, body) => messages.push(body),
            downloadProfile
        })
    );
    const actions = {
        scheduled: () => update.update(),
        manual: () => page.updateSubscription(page.profiles[0]),
        all: () => page.handleUpdateAllProfiles(),
        panel: () => page.updateConfig({ url, selectAfterUpdated: true }),
        protocol: () => desktop.open([`clash://install-config?url=${encodeURIComponent(url)}`])
    };
    let flushWatch, reopen, drainWatch, counts;
    if (observe) {
        let observed = deferred();
        let watch;
        let directory = folder;
        monitor = new ProfileFileMonitor({
            repository: {
                modificationTimes: profiles.modificationTimes,
                watch: (directory, onChange) => (watch = profiles.watch(directory, onChange))
            },
            view: {
                directory: () => directory,
                tick() {},
                publishTimes() {},
                reapplySelected: async (file) => {
                    const { profileActivation, coreRunRevision } = page.homeState;
                    const target = profileRefreshTarget(profileActivation, page.profilesPath, coreRunRevision);
                    if (target?.time !== file) return;
                    const index = page.profiles.findIndex((item) => item.time === file);
                    if (index >= 0) await page.switchProfile(index, target.refreshOnly);
                }
            },
            timing: {
                scheduler: {
                    add() {
                        return "unused";
                    },
                    stop() {}
                },
                debounce(callback, delay) {
                    assert.equal(delay, 50);
                    if (externalPair) {
                        // Touching one file may yield more than one OS event.
                        // Await the actual debounce, not the first raw signal.
                        let burst;
                        const run = require("../../main/node_modules/lodash/debounce")(async () => {
                            const current = burst;
                            burst = undefined;
                            const writes = [];
                            if (nativeBatch) await nativeBatch.run(writes, callback);
                            else await callback();
                            current.resolve(writes);
                        }, delay);
                        return Object.assign(
                            () => {
                                if (!burst) {
                                    burst = deferred();
                                    if (nativeBatch) scheduled.push(burst.promise);
                                }
                                const current = burst;
                                changed = () => current.promise;
                                observed.resolve();
                                if (firstBurst) firstBurst.push(run);
                                else run();
                            },
                            {
                                cancel() {
                                    firstBurst = undefined;
                                    run.cancel();
                                }
                            }
                        );
                    }
                    return (...args) => {
                        changed = () => callback(...args);
                        observed.resolve();
                    };
                }
            }
        });
        await monitor.activate();
        t.signal.throwIfAborted();
        await watch.ready;
        t.signal.throwIfAborted();
        reopen = async () => {
            directory = "";
            await monitor.synchronize();
            await watch.close();
            observed = deferred();
            externalEvent = deferred();
            changed = undefined;
            directory = folder;
            await monitor.synchronize();
            await watch.ready;
        };
        drainWatch = async (rule) => {
            await observed.promise;
            if (nativeBatch) {
                // Include windows scheduled while an older callback is still
                // running. Check each one before advancing to the next write.
                assert.ok(scheduled.length > 0);
                for (const result of scheduled) {
                    assert.deepEqual(await result, [rule]);
                    expectedWrites.push(rule);
                }
                scheduled.length = 0;
                changed = undefined;
                observed = deferred();
                assert.deepEqual(reloads, expectedWrites);
                assert.deepEqual(counts(), [expectedWrites.length, expectedWrites.length]);
                return;
            }
            const run = changed;
            changed = undefined;
            observed = deferred();
            await run();
        };
        flushWatch = async () => {
            // A queued notification from setup cannot stand in for this publication.
            if (observations.length) await (entry === "legacy" ? externalEvent : downloadEvent).promise;
            await watch.close();
            if (changed) await drainWatch("MATCH,DIRECT");
            monitor.dispose();
        };
    }
    return {
        retry: () => page.switchProfile(0),
        async editDocument(type) {
            const documents = new ProfileDocumentSession({ repository: profiles, codec: yaml });
            const view = { profilesPath: folder, profileName: time };
            await documents.read(view);
            const config = { rules: ["MATCH,REJECT"] };
            const save = () =>
                type === "raw"
                    ? profiles.writeProfile(folder, time, yaml.stringify(config))
                    : type === "rules"
                      ? documents.update(view, (doc) => {
                            doc.rules = config.rules;
                        })
                      : documents.write(view, config);
            let saving = save();
            let unmarkedRefresh;
            if (fault === "beforeSave") {
                await staged.promise;
                const file = path.join(folder, "before.tmp");
                fs.writeFileSync(file, "rules: ['MATCH,EXTERNAL']\n");
                externalEvent = deferred();
                fs.renameSync(file, target);
                await externalEvent.promise;
                await drainWatch();
                assert.deepEqual(reloads, ["MATCH,EXTERNAL"]);
                assert.deepEqual(model.currentProfilePayload.rules, ["MATCH,EXTERNAL"]);
                forward.resolve();
                // A draft based on the old file must fail. After reopening
                // the current file, an intentional later save still wins.
                await assert.rejects(saving, /Profile file operation failed/);
                assert.deepEqual(yaml.parse(fs.readFileSync(target, "utf8")).rules, ["MATCH,EXTERNAL"]);
                const latest = await documents.read(view);
                assert.deepEqual(latest.rules, ["MATCH,EXTERNAL"]);
                saving = save();
            } else if (unmarked || externalPair) {
                await staged.promise;
                // The host has committed the edit; its renderer reply is still held.
                if (separate) assert.ok(Number.isSafeInteger(editId));
                if (publishEvent && !dropEditorId) {
                    publishEvent();
                    await editorEvent.promise;
                    assert.deepEqual(deliveries, [[editId]]);
                }
                const file = path.join(folder, "replacement.tmp");
                fs.writeFileSync(
                    file,
                    fault === "unmarkedSame" ? fs.readFileSync(target) : "rules: ['MATCH,EXTERNAL']\n"
                );
                externalEvent = deferred();
                fs.renameSync(file, target);
                publishEvent?.();
                await externalEvent.promise;
                if (externalPair) {
                    if (separate) {
                        if (publishEvent) assert.deepEqual(deliveries.at(-1), ["replaced-edit", editId]);
                        startFirstBurst(1);
                        await drainWatch("MATCH,EXTERNAL");
                        if (publishEvent) {
                            assert.deepEqual(reloads, ["MATCH,EXTERNAL"]);
                            assert.deepEqual(counts(), [1, 1]);
                        }
                        assert.deepEqual(model.currentProfilePayload.rules, ["MATCH,EXTERNAL"]);
                        assert.equal(model.profileActivation.phase, "applied");
                    }
                    externalEvent = deferred();
                    if (fault === "touchAgain") {
                        const stamp = fs.statSync(target);
                        fs.utimesSync(target, stamp.atime, new Date(stamp.mtimeMs - 2000));
                    } else {
                        fs.writeFileSync(file, "rules: ['MATCH,DIRECT']\n");
                        fs.renameSync(file, target);
                        publishEvent?.();
                    }
                    await externalEvent.promise;
                    if (publishEvent)
                        assert.deepEqual(deliveries, [
                            ...(dropEditorId ? [] : [[editId]]),
                            ["replaced-edit", editId],
                            []
                        ]);
                    if (firstBurst) startFirstBurst(2);
                }
                unmarkedRefresh = drainWatch("MATCH,DIRECT");
                if (fault === "unmarkedSlow") await submitted.promise;
                else await unmarkedRefresh;
                if (publishEvent) {
                    assert.deepEqual(reloads, ["MATCH,EXTERNAL", "MATCH,DIRECT"]);
                    assert.deepEqual(counts(), [2, 2]);
                }
                forward.resolve();
            } else if (afterReply || fault === "externalEdit" || fault === "sameEdit") {
                await staged.promise;
                await editorEvent.promise;
                const replacement = path.join(folder, "editor-replacement.tmp");
                fs.writeFileSync(
                    replacement,
                    fault === "externalEdit" || fault === "lateExternal"
                        ? "rules: ['MATCH,DIRECT']\n"
                        : fs.readFileSync(target)
                );
                externalEvent = deferred();
                fs.renameSync(replacement, target);
                await externalEvent.promise;
                forward.resolve();
            } else if (fault === "retiredEditor" || fault === "watchFirst") {
                await staged.promise;
                await editorEvent.promise;
                if (fault === "retiredEditor") documents.retire(view);
                else await drainWatch();
                forward.resolve();
            }
            const saved = await saving;
            if (type === "raw") await externalEvent.promise;
            else if (fault === "noDone") await editorEvent.promise;
            if (type !== "raw") assert.equal(saved, fault !== "retiredEditor");
            if (saved && fault !== "noDone") {
                page.editProfileName = time;
                const apply = page.switchProfile;
                let pending;
                page.switchProfile = (...args) => (pending = apply.call(page, ...args));
                const beforeDone = changed;
                page.editDone();
                if (separate) {
                    assert.equal(pending, undefined);
                    const covered = deliveries.some(
                        ([kind, id]) => kind === editId || (kind === "replaced-edit" && id === editId)
                    );
                    assert.equal(changed === beforeDone, covered);
                }
                editDone = true;
                const beforeReplay = changed;
                for (const deliver of delayedEditorEvents) deliver();
                if (afterReply) {
                    assert.ok(delayedEditorEvents.length > 0);
                    assert.notEqual(changed, beforeReplay);
                }
                if (fault === "normal" && type !== "raw") await editorEvent.promise;
                if (unmarkedRefresh) {
                    accept.resolve();
                    await unmarkedRefresh;
                }
                if (firstExternal) {
                    await externalEvent.promise;
                    if (pending) await (fault === "externalFirstSlow" ? submitted.promise : pending);
                    const observed = drainWatch();
                    await Promise.race([observed, submitted.promise]);
                    accept.resolve();
                    await observed;
                }
                await pending;
            }
        },
        async activate(groupFailure = false) {
            let mixes = 0;
            if (groupFailure)
                await store.dispatch("PATCH_PROFILE", {
                    time,
                    patch: { selected: [{ name: "group", now: "selection" }] }
                });
            Object.assign(model, {
                profileActivation: null,
                settings: { mixinType: 1, mixinCode: "inert fixture" },
                isMixinEnable: true,
                confData: {},
                menuItems: [],
                clashApi: {
                    async selectProxy() {
                        return { status: groupFailure ? 400 : 204 };
                    },
                    async putConfig({ payload }) {
                        reloads.push(yaml.parse(payload).rules[0]);
                        nativeBatch?.getStore()?.push(reloads.at(-1));
                        if ((firstExternal || unmarked) && model.currentProfilePayload && reloads.length === 1) {
                            submitted.resolve();
                            if (fault === "externalFirstSlow" || fault === "unmarkedSlow") await accept.promise;
                        }
                        return { status: 204 };
                    },
                    async closeConnections() {}
                },
                setCurrentProfilePayload({ payload }) {
                    this.currentProfilePayload = payload;
                },
                setMenuItems({ items }) {
                    this.menuItems = items;
                },
                killSpawned() {},
                refreshProfile: (options) =>
                    refreshProfile(model, {
                        ...options,
                        readProfileSource: profiles.readProfile,
                        path,
                        yaml,
                        platform: "win32",
                        messages: {},
                        profileNetworkEffects: { hasTap: () => false },
                        runMixin: async ({ content }) => {
                            mixes++;
                            return content;
                        }
                    }),
                checkDownload: homePage({ profileFiles: profiles, verifyProfileSource, getLanguage: () => labels })
                    .methods.checkDownload
            });
            page.switchProfile = switchProfile;
            assert.equal(await page.switchProfile(0), true);
            assert.deepEqual(reloads, ["MATCH,DIRECT"]);
            assert.equal(mixes, 1);
            mixes = 0;
            reloads.length = 0;
            const preparation = t.mock.method(ProfilePreparation.prototype, "prepare");
            // Other fixtures can prepare the same filename in a different directory.
            counts = () => [
                preparation.mock.calls.filter((call) => call.arguments[0].profilesPath === folder).length,
                mixes
            ];
            return counts;
        },
        flushWatch,
        drainWatch,
        expectedWrites,
        async nextChange(rule) {
            externalEvent = deferred();
            const file = path.join(folder, "next.tmp");
            fs.writeFileSync(file, rule === undefined ? fs.readFileSync(target) : yaml.stringify({ rules: [rule] }));
            fs.renameSync(file, target);
            await externalEvent.promise;
            await drainWatch();
        },
        reopen,
        currentWrite,
        legacy: () => handlers["profile-download"](event, { id: 1, url, time, headersString: headers, home }),
        start: actions[entry],
        actions,
        download: () => downloadProfile({ url, time, headersString: headers }),
        append: () => downloadProfile({ url: url + "/new" }),
        blockRecovery: () => fs.mkdirSync(path.join(folder, ".list.yml.valid")),
        added: () => fs.readdirSync(folder).filter((file) => /^\d+-[\da-f-]+\.yml$/.test(file)),
        replaceNew: () =>
            fs.writeFileSync(
                path.join(
                    folder,
                    fs.readdirSync(folder).find((file) => /^\d+-[\da-f-]+\.yml$/.test(file))
                ),
                "replaced"
            ),
        writtenDigest: () => createHash("sha256").update(fs.readFileSync(target)).digest("hex"),
        receiptMatches: (value) => value === receiptDigest,
        replace: () => fs.writeFileSync(target, "rules: ['MATCH,DIRECT']\n"),
        containsDigest: (digest) =>
            fs.readdirSync(folder).some((file) => fs.readFileSync(path.join(folder, file), "utf8").includes(digest)),
        framePair: async () => {
            const request = { id: 1, url, home, time, headersString: headers, headersDigest: expected };
            const invoke = handlers["profile-download"];
            const old = invoke(event, request);
            owner.mainFrame = {};
            await assert.rejects(old, { code: "CFW_PROFILE_DOWNLOAD_FAILED" });
            assert.equal(workerStarts, 0);
            assert.equal(observations.length, 0);
            assert.ok(fs.readFileSync(target, "utf8").includes("MATCH,DIRECT"));
            assert.equal(yaml.parse(fs.readFileSync(list, "utf8")).files[0].homeWeb, undefined);
            assert.throws(() => invoke(event, request), /sender/);
            release.resolve();
            const current = await invoke({ ...event, senderFrame: owner.mainFrame }, request);
            assert.equal(current.result.success, true);
            assert.ok(current.sourceDigest === createHash("sha256").update(fs.readFileSync(target)).digest("hex"));
            assert.equal(workerStarts, 1);
            assert.equal(forwarded, false);
        },
        staged,
        second,
        allowSecond,
        forward,
        arrival,
        release,
        observations,
        messages,
        reloads,
        model,
        async external(kind, reload) {
            external(kind);
            if (reload) await store.dispatch("LOAD_PROFILES");
        },
        disk: () =>
            yaml.parse(fs.readFileSync(list, "utf8")).files.map((file) => ({
                usage: file.subInfo?.download,
                home: file.homeWeb,
                name: file.name,
                replaced: file.url === "https://example.invalid/other"
            })),
        async edit(change) {
            page.$input = async () => ({
                url,
                headers: change ? "X-Fixture: " + next : headers,
                interval: 1,
                name: "edited"
            });
            await page.handleEditItem(0);
            const saved = yaml.parse(fs.readFileSync(list, "utf8")).files[0];
            assert.ok(saved.headers.endsWith(change ? next : marker));
        },
        read: () => yaml.parse(fs.readFileSync(target, "utf8")).rules[0],
        metadata: () => yaml.parse(fs.readFileSync(list, "utf8")).files[0].homeWeb,
        assertMetadata(version) {
            for (const file of [model.profiles.files[0], yaml.parse(fs.readFileSync(list, "utf8")).files[0]]) {
                assert.equal(file.homeWeb, "https://example.invalid/home" + version);
                assert.equal(file.subInfo.download, version);
            }
        },
        assertPrivate() {
            const output = JSON.stringify([messages, reloads, model.profileUpdateFailed, model.failedProfileTimes]);
            assert.ok(!output.includes(marker) && !output.includes(next) && !output.includes(url));
            assert.equal(compared, true);
            assert.equal(forwarded, false);
            assert.ok(!output.includes(expected));
            for (const file of fs.readdirSync(folder, { withFileTypes: true }))
                if (file.isFile()) assert.ok(!fs.readFileSync(path.join(folder, file.name), "utf8").includes(expected));
        }
    };
}

function subscriptionCase(parent, name, run) {
    // A cancelled child can finish after its parent timed out. Node may then
    // schedule parent.test() as an unrelated top-level test.
    parent.signal.throwIfAborted();
    return parent.test(name, run);
}

test("an aborted subscription group cannot start another case outside its parent", async () => {
    const controller = new AbortController();
    const started = [];
    const parent = {
        signal: controller.signal,
        test(name, run) {
            started.push(name);
            return run();
        }
    };
    await subscriptionCase(parent, "pending", async () => controller.abort());
    assert.throws(
        () => subscriptionCase(parent, "late", () => {}),
        (error) => error === controller.signal.reason
    );
    assert.deepEqual(started, ["pending"]);
});

for (const dropEditorId of [false, true])
    test(
        "a second same-file event before editor acknowledgement retains the confirmed replacement" +
            (dropEditorId ? " without a numeric event" : ""),
        { timeout: 15000 },
        async (t) => {
            for (const type of ["profile", "rules"])
                for (const fault of ["touchAgain", "replaceAgain", "separateAgain"])
                    await subscriptionCase(t, type + " " + fault, async (t) => {
                        const h = await subscription(t, "manual", 200, false, true, undefined, fault, { dropEditorId });
                        const counts = await h.activate();
                        await h.editDocument(type);
                        await h.flushWatch();
                        const last = fault === "touchAgain" ? "MATCH,EXTERNAL" : "MATCH,DIRECT";
                        const expected = fault === "separateAgain" ? ["MATCH,EXTERNAL", last] : [last];
                        assert.deepEqual(h.reloads, expected);
                        assert.deepEqual(counts(), [expected.length, expected.length]);
                        assert.deepEqual(h.model.currentProfilePayload.rules, [last]);
                        assert.equal(h.read(), last);
                        assert.equal(h.model.profileActivation.phase, "applied");
                    });
        }
    );
test(
    "native external replacements before editor acknowledgement apply once per batch",
    { timeout: 15000 },
    async (t) => {
        const h = await subscription(t, "manual", 200, false, true, undefined, "nativeSeparate");
        const counts = await h.activate();
        await h.editDocument("profile");
        await h.flushWatch();
        assert.ok(h.expectedWrites.includes("MATCH,EXTERNAL"));
        assert.ok(h.expectedWrites.includes("MATCH,DIRECT"));
        assert.deepEqual(h.reloads, h.expectedWrites);
        assert.deepEqual(counts(), [h.expectedWrites.length, h.expectedWrites.length]);
        assert.deepEqual(h.model.currentProfilePayload.rules, ["MATCH,DIRECT"]);
        assert.equal(h.read(), "MATCH,DIRECT");
        assert.equal(h.model.profileActivation.phase, "applied");
    }
);

test("a later same-content save still reloads the last external replacement", { timeout: 15000 }, async (t) => {
    const h = await subscription(t, "manual", 200, false, true, undefined, "replaceAgain");
    const counts = await h.activate();
    await h.editDocument("profile");
    assert.deepEqual(h.reloads, ["MATCH,DIRECT"]);
    assert.deepEqual(counts(), [1, 1]);
    await h.nextChange();
    await h.flushWatch();
    assert.deepEqual(h.reloads, ["MATCH,DIRECT", "MATCH,DIRECT"]);
    assert.deepEqual(counts(), [2, 2]);
    assert.equal(h.model.profileActivation.phase, "applied");
});

test("cancelling subscription setup retires the fixture before a delayed list read returns", async (t) => {
    const controller = new AbortController();
    const watch = t.mock.method(fs, "watch");
    const cleanups = [];
    const dispose = async () => {
        for (const cleanup of cleanups.splice(0)) await cleanup();
    };
    t.after(dispose);
    let registrations;
    const context = { signal: controller.signal, after: (cleanup) => cleanups.push(cleanup) };
    const setup = subscription(context, "manual", 200, false, true, undefined, "normal", {
        async afterLoad(folder, ipc) {
            // Cancel before the caller can use the real LOAD_PROFILES result.
            registrations = t.mock.method(ipc, "handle");
            controller.abort();
            await dispose();
            assert.equal(fs.existsSync(folder), false);
        }
    });
    await assert.rejects(setup, (error) => error === controller.signal.reason);
    assert.equal(registrations.mock.callCount(), 0);
    assert.equal(cleanups.length, 0);
    assert.equal(watch.mock.callCount(), 0);
});

test("preparation counts belong to the current subscription even when filenames match", async (t) => {
    const first = await subscription(t, "manual");
    const counts = await first.activate();
    const second = await subscription(t, "manual");
    const other = await second.activate();
    assert.deepEqual(counts(), [0, 0]);
    await first.retry();
    await first.retry();
    assert.deepEqual(counts(), [2, 2]);
    assert.deepEqual(other(), [0, 0]);
});

test("separate external replacements after a saved edit each apply their own file", { timeout: 15000 }, async (t) => {
    const h = await subscription(t, "manual", 200, false, true, undefined, "normal");
    const counts = await h.activate();
    await h.editDocument("profile");
    await h.drainWatch();
    assert.deepEqual(h.reloads, ["MATCH,REJECT"]);
    await h.nextChange("MATCH,EXTERNAL");
    await h.nextChange("MATCH,DIRECT");
    await h.flushWatch();
    assert.deepEqual(h.reloads, ["MATCH,REJECT", "MATCH,EXTERNAL", "MATCH,DIRECT"]);
    assert.deepEqual(h.model.currentProfilePayload.rules, ["MATCH,DIRECT"]);
    assert.equal(h.read(), "MATCH,DIRECT");
    assert.equal(h.model.profileActivation.phase, "applied");
    assert.deepEqual(counts(), [3, 3]);
});
test(
    "an external change blocks a stale editor draft and a later save after reopening still applies once",
    { timeout: 15000 },
    async (t) => {
        for (const type of ["profile", "rules"])
            await subscriptionCase(t, type, async (t) => {
                const h = await subscription(t, "manual", 200, false, true, undefined, "beforeSave");
                const counts = await h.activate();
                await h.editDocument(type);
                await h.flushWatch();
                assert.equal(h.read(), "MATCH,REJECT");
                assert.deepEqual(h.reloads, ["MATCH,EXTERNAL", "MATCH,REJECT"]);
                assert.deepEqual(h.model.currentProfilePayload.rules, ["MATCH,REJECT"]);
                assert.equal(h.model.profileActivation.phase, "applied");
                assert.equal(h.model.profileActivation.runningTime, "one.yml");
                assert.deepEqual(counts(), [2, 2]);
            });
    }
);
test(
    "an external editor publishing before the first native marker applies once even if the core reply is pending",
    { timeout: 15000 },
    async (t) => {
        for (const type of ["profile", "rules"])
            for (const fault of ["externalFirst", "externalFirstSlow", "unmarked", "unmarkedSame", "unmarkedSlow"]) {
                await subscriptionCase(t, type + " " + fault, async (t) => {
                    const h = await subscription(t, "manual", 200, false, true, undefined, fault);
                    const counts = await h.activate();
                    await h.editDocument(type);
                    await h.flushWatch();
                    const expected = fault === "unmarkedSame" ? "MATCH,REJECT" : "MATCH,EXTERNAL";
                    assert.equal(h.read(), expected);
                    assert.deepEqual(h.reloads, [expected]);
                    assert.deepEqual(counts(), [1, 1]);
                    assert.equal(h.model.profileActivation.phase, "applied");
                    assert.deepEqual(h.model.currentProfilePayload.rules, [expected]);
                });
            }
    }
);
test(
    "one editor save triggers one preparation with either signal first, or with only the watcher",
    { timeout: 30000 },
    async (t) => {
        for (const type of ["profile", "rules", "raw"])
            for (const fault of type === "raw"
                ? ["normal"]
                : [
                      "normal",
                      "watchFirst",
                      "retiredEditor",
                      "noDone",
                      "externalEdit",
                      "sameEdit",
                      "lateExternal",
                      "lateSame"
                  ])
                await subscriptionCase(t, type + " " + fault, async (t) => {
                    const h = await subscription(t, "manual", 200, false, true, undefined, fault);
                    const counts = await h.activate();
                    await h.editDocument(type);
                    await h.flushWatch();
                    const expected =
                        fault === "externalEdit" || fault === "lateExternal" ? "MATCH,DIRECT" : "MATCH,REJECT";
                    assert.equal(h.read(), expected);
                    assert.deepEqual(h.reloads, [expected]);
                    assert.deepEqual(counts(), [1, 1]);
                });
    }
);
test("subscription failures after a write cannot claim the new file is running", { timeout: 40000 }, async (t) => {
    for (const entry of ["manual", "all", "scheduled", "panel", "protocol"])
        for (const failure of ["refused", "downloadLost", "normal"])
            await subscriptionCase(t, entry + " " + failure, async (t) => {
                const h = await subscription(t, entry, 200, false, true, undefined, failure);
                const counts = await h.activate();
                h.release.resolve();
                await h.start();
                await h.flushWatch();
                assert.equal(h.read(), "MATCH,REJECT");
                const applied = failure === "normal";
                assert.deepEqual(h.reloads, applied ? ["MATCH,REJECT"] : []);
                assert.deepEqual(counts(), applied ? [1, 1] : [0, 0]);
                assert.equal(h.model.profileActivation.phase, applied ? "applied" : "unknown");
                assert.equal(h.model.profileActivation.runningTime, applied ? "one.yml" : undefined);
                if (!applied) {
                    assert.match(h.model.profileActivation.message, /next (?:start|launch)|下次启动/i);
                    assert.equal(h.messages.length, 1);
                    assert.equal(h.metadata(), undefined);
                    assert.equal(await h.retry(), true);
                    assert.deepEqual(h.reloads, ["MATCH,REJECT"]);
                    assert.deepEqual(counts(), [1, 1]);
                    assert.equal(h.model.profileActivation.phase, "applied");
                }
                h.assertPrivate();
            });
});
test("a lost download does not resolve a prior group restoration failure", async (t) => {
    const h = await subscription(t, "manual", 200, false, false, undefined, "downloadLost");
    const counts = await h.activate(true);
    const expected = [{ name: "group", now: "selection" }];
    assert.deepEqual(h.model.profileActivation.unrestored, expected);
    h.release.resolve();
    await h.start();
    assert.equal(h.model.profileActivation.phase, "unknown");
    assert.deepEqual(h.model.profileActivation.unrestored, expected);
    assert.deepEqual(counts(), [0, 0]);
    h.assertPrivate();
});
test("an uncertain reply alone does not retire a still matching running profile", async (t) => {
    const h = await subscription(t, "manual", 200, false, false, undefined, "lostBeforeHost");
    const counts = await h.activate();
    await h.start();
    assert.equal(h.model.profileActivation.phase, "applied");
    assert.equal(h.model.profileActivation.runningTime, "one.yml");
    assert.match(h.model.profileActivation.warnings.join(" "), /next start/);
    assert.deepEqual(counts(), [0, 0]);
    assert.deepEqual(h.reloads, []);
    assert.equal(h.messages.length, 1);
    assert.equal(h.read(), "MATCH,DIRECT");
    h.assertPrivate();
});

test("a known invalid recovery target prevents replacement of subscription files", { timeout: 20000 }, async (t) => {
    const h = await subscription(t, "manual");
    h.blockRecovery();
    h.release.resolve();
    const result = await h.download();
    assert.equal(result.success, false);
    assert.equal(h.read(), "MATCH,DIRECT");
    assert.equal(h.metadata(), undefined);
    assert.deepEqual(h.reloads, []);
    h.assertPrivate();
});
test("a new download is published only after its own file and list can be confirmed", { timeout: 20000 }, async (t) => {
    for (const fault of [
        "lost",
        "downloadLost",
        "replaced",
        "external",
        "refused",
        "normal",
        "grantSame",
        "grantChanged"
    ])
        await subscriptionCase(t, fault, async (t) => {
            const h = await subscription(
                t,
                "panel",
                200,
                fault === "downloadLost" ? false : "afterWrite",
                false,
                undefined,
                fault
            );
            h.release.resolve();
            const pending = h.append();
            if (fault !== "downloadLost") {
                await h.staged.promise;
                if (fault === "replaced") h.replaceNew();
                if (fault === "external") await h.external("other", false);
                h.forward.resolve();
            }
            const result = await pending;
            const accepted = ["lost", "normal"].includes(fault);
            assert.equal(result.success, accepted);
            assert.equal(h.model.profiles.files.length, accepted ? 2 : 1);
            assert.equal(h.disk().length, accepted || fault === "external" ? 2 : 1);
            if (fault === "external") assert.equal(h.disk()[1].name, "external");
            if (accepted) {
                assert.equal(result.targetTime, h.added()[0]);
                assert.equal(h.model.profiles.files[1].time, result.targetTime);
                assert.equal(typeof result.matchesDownload, "function");
                assert.equal(h.disk()[1].usage, 1);
            }
            if (["replaced", "downloadLost", "grantSame", "grantChanged"].includes(fault))
                assert.equal(h.added().length, 1);
            if (fault === "refused") assert.deepEqual(h.added(), []);
            assert.equal(h.read(), "MATCH,DIRECT");
            assert.deepEqual(h.reloads, []);
        });
});
test(
    "a following HTTP request can replace the previous download after its own list save returns",
    { timeout: 20000 },
    async (t) => {
        for (const replacement of ["same", "different"])
            for (const stage of ["before patch", "before acknowledgement", "subsequent external edit"])
                await subscriptionCase(t, replacement + " " + stage, async (t) => {
                    const h = await subscription(
                        t,
                        "manual",
                        200,
                        stage === "before patch" ? "afterWrite" : false,
                        false,
                        replacement,
                        "saveStaged"
                    );
                    const first = h.start();
                    h.release.resolve();
                    await h.staged.promise;
                    assert.equal(h.disk()[0].usage, stage === "before patch" ? undefined : 1);
                    assert.equal(h.model.profiles.files[0].subInfo, undefined);
                    const next = h.actions.protocol();
                    await h.second.promise;
                    h.forward.resolve();
                    await first;
                    h.assertMetadata(1);
                    if (stage === "subsequent external edit") await h.external("metadata", true);
                    h.allowSecond.resolve();
                    await next;
                    if (stage === "subsequent external edit") {
                        assert.equal(h.disk()[0].usage, 9);
                        assert.equal(h.model.profiles.files[0].subInfo.download, 9);
                        assert.deepEqual(h.reloads, ["one.yml"]);
                        h.assertPrivate();
                        return;
                    }
                    h.assertMetadata(2);
                    assert.deepEqual(h.reloads, ["one.yml", "one.yml"]);
                    h.assertPrivate();
                });
    }
);

test(
    "subscription metadata cannot overwrite an independent editor or activate an unconfirmed file",
    { timeout: 30000 },
    async (t) => {
        for (const kind of ["metadata", "name", "other", "url"])
            for (const reload of [false, true])
                await subscriptionCase(t, kind + (reload ? " reloaded" : " not reloaded"), async (t) => {
                    const h = await subscription(t, "manual", 200, "afterWrite");
                    const pending = h.start();
                    h.release.resolve();
                    await h.staged.promise;
                    await h.external(kind, reload);
                    const changed = h.disk();
                    h.forward.resolve();
                    await pending;
                    if (reload && (kind === "name" || kind === "other")) {
                        assert.equal(h.disk()[0].usage, 1);
                        assert.equal(h.disk()[kind === "name" ? 0 : 1].name, "external");
                        assert.deepEqual(h.reloads, ["one.yml"]);
                        assert.deepEqual(h.messages, []);
                    } else {
                        assert.deepEqual(h.disk(), changed);
                        assert.deepEqual(h.reloads, []);
                        assert.equal(h.messages.length, reload && kind === "url" ? 0 : 1);
                    }
                    assert.equal(h.read(), "MATCH,REJECT");
                    h.assertPrivate();
                });
    }
);

test(
    "list replacement must still match the disk index and the downloaded body at publication",
    { timeout: 30000 },
    async (t) => {
        for (const fault of ["queued", "during", "refused", "lost", "replaced"])
            await subscriptionCase(t, fault, async (t) => {
                const h = await subscription(t, "manual", 200, "afterWrite", false, undefined, fault);
                const pending = h.start();
                h.release.resolve();
                await h.staged.promise;
                if (fault === "replaced") h.replace();
                h.forward.resolve();
                await pending;
                if (fault === "lost") {
                    assert.equal(h.disk()[0].usage, 1);
                    assert.equal(h.model.profiles.files[0].subInfo.download, 1);
                    assert.deepEqual(h.reloads, ["one.yml"]);
                    assert.deepEqual(h.messages, []);
                } else {
                    if (fault === "during" || fault === "queued") assert.equal(h.disk()[1]?.name, "external");
                    assert.equal(h.disk()[0].usage, undefined);
                    assert.equal(h.model.profiles.files[0].homeWeb, undefined);
                    assert.deepEqual(h.reloads, []);
                    assert.equal(h.messages.length, 1);
                    assert.match(h.messages[0], /next (?:start|launch)|下次启动/i);
                }
                assert.equal(h.read(), fault === "replaced" ? "MATCH,DIRECT" : "MATCH,REJECT");
                h.assertPrivate();
            });
    }
);

test(
    "a delayed receipt cannot replace newer usage, homepage or activation for the same account",
    { timeout: 20000 },
    async (t) => {
        for (const replacement of ["same", "different"])
            for (const entry of ["manual", "scheduled", "panel", "protocol"])
                await subscriptionCase(t, entry + " then protocol with " + replacement + " bytes", async (t) => {
                    const h = await subscription(t, entry, 200, "afterWrite", false, replacement);
                    const first = h.start();
                    h.release.resolve();
                    await h.staged.promise;
                    await h.actions.protocol();
                    h.assertMetadata(2);
                    assert.deepEqual(h.reloads, ["one.yml"]);
                    h.forward.resolve();
                    await first;
                    h.assertMetadata(2);
                    assert.deepEqual(h.reloads, ["one.yml"]);
                    assert.equal(h.messages.length, 1);
                    assert.equal(h.read(), replacement === "different" ? "MATCH,DIRECT" : "MATCH,REJECT");
                    await h.actions.protocol();
                    assert.deepEqual(h.reloads, ["one.yml", "one.yml"]);
                    h.assertMetadata(3);
                    h.assertPrivate();
                });
    }
);

test(
    "a slow native lookup cannot reverse the next download decision for the same file",
    { timeout: 20000 },
    async (t) => {
        for (const replacement of ["same", "different"])
            await subscriptionCase(t, replacement, async (t) => {
                const h = await subscription(t, "manual", 200, false, true, replacement, "lateStat");
                h.release.resolve();
                await h.start();
                await h.staged.promise;
                await h.start();
                await h.currentWrite.promise;
                h.forward.resolve();
                await new Promise((resolve) => setImmediate(resolve));
                await h.flushWatch();
                assert.deepEqual(h.reloads, ["one.yml", "one.yml"]);
                h.assertMetadata(2);
                h.assertPrivate();
            });
    }
);
test(
    "a returning route recognizes its live dashboard update but a legacy write still needs its watcher",
    { timeout: 20000 },
    async (t) => {
        for (const entry of ["manual", "scheduled", "legacy"])
            await subscriptionCase(t, entry, async (t) => {
                const h = await subscription(t, entry, 200, false, true);
                const pending = entry === "legacy" ? h.legacy() : h.start();
                await h.arrival.promise;
                await h.reopen();
                h.release.resolve();
                await pending;
                assert.deepEqual(h.reloads, entry === "legacy" ? [] : ["one.yml"]);
                await h.flushWatch();
                assert.deepEqual(h.reloads, ["one.yml"]);
                if (entry !== "legacy") h.assertPrivate();
            });
    }
);
test(
    "native events from a completed subscription write cannot apply it a second time",
    { timeout: 20000 },
    async (t) => {
        for (const entry of ["manual", "scheduled", "panel", "protocol"])
            await subscriptionCase(t, entry, async (t) => {
                const h = await subscription(t, entry, 200, false, true);
                h.release.resolve();
                await h.start();
                assert.deepEqual(h.reloads, ["one.yml"]);
                await h.flushWatch();
                assert.deepEqual(h.reloads, ["one.yml"]);
                h.assertPrivate();
            });
    }
);

test(
    "the download comparison follows the host commit even if the profile changes before IPC arrives",
    { timeout: 20000 },
    async (t) => {
        const h = await subscription(t, "manual", 200, "afterWrite");
        const pending = h.download();
        h.release.resolve();
        await h.staged.promise;
        const committed = h.writtenDigest();
        h.replace();
        assert.equal(h.receiptMatches(committed), true);
        assert.equal(h.receiptMatches(h.writtenDigest()), false);
        h.forward.resolve();
        const blocked = await pending;
        assert.equal(blocked.success, false);
        assert.equal(blocked.code, "CFW_PROFILE_METADATA_UNCONFIRMED");
        assert.equal(JSON.stringify(blocked).includes(committed), false);
        assert.equal(h.metadata(), undefined);
        const result = await h.download();
        h.replace();
        assert.equal(result.success, true);
        assert.equal(result.matchesDownload(committed), true);
        assert.equal(result.matchesDownload(h.writtenDigest()), false);
        assert.equal(JSON.stringify(result).includes(committed), false);
        assert.equal(h.containsDigest(committed), false);
        h.assertPrivate();
    }
);

test(
    "the same valid saved account can start a worker only in its live dashboard frame",
    { timeout: 20000 },
    async (t) => {
        const h = await subscription(t, "manual");
        await h.framePair();
        assert.deepEqual(h.observations, [{ original: true, absent: false }]);
        assert.equal(h.read(), "MATCH,REJECT");
    }
);

test(
    "an account changed before the host snapshot cannot start even a pasted request",
    { timeout: 20000 },
    async (t) => {
        for (const entry of ["manual", "scheduled", "panel", "protocol"])
            await subscriptionCase(t, entry, async (t) => {
                const h = await subscription(t, entry, 200, true);
                const pending = h.start();
                await h.staged.promise;
                await h.edit(true);
                h.release.resolve();
                h.forward.resolve();
                await pending;
                assert.deepEqual(h.observations, []);
                assert.equal(h.read(), "MATCH,DIRECT");
                assert.equal(h.metadata(), undefined);
                assert.deepEqual(h.reloads, []);
                assert.deepEqual(h.messages, []);
                h.assertPrivate();
            });
    }
);

for (const entry of ["manual", "scheduled", "panel", "protocol"])
    test(`${entry} ties a response to unchanged subscription headers`, { timeout: 20000 }, async (t) => {
        for (const change of ["account", "late 404", "rename"])
            await subscriptionCase(t, change, async () => {
                const h = await subscription(t, entry, change === "late 404" ? 404 : 200);
                const pending = h.start();
                await h.arrival.promise;
                const explicit = entry === "manual" || entry === "scheduled";
                assert.deepEqual(h.observations, [{ original: explicit, absent: !explicit }]);
                const changed = change !== "rename";
                await h.edit(changed);
                h.release.resolve();
                await pending;
                h.assertPrivate();
                assert.equal(h.read(), changed ? "MATCH,DIRECT" : "MATCH,REJECT");
                assert.equal(h.metadata(), changed ? undefined : "https://example.invalid/home");
                assert.deepEqual(h.reloads, changed ? [] : ["one.yml"]);
                assert.deepEqual(h.model.failedProfileTimes, []);
                assert.equal(h.messages.length, !changed && entry === "protocol" ? 1 : 0);
            });
    });
