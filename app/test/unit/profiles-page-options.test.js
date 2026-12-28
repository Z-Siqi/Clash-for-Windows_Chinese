"use strict";

const { homeWorkflow } = require("../fixtures/home-workflow");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
    createProfilesPageOptions,
    MANUAL_STOP
} = require("../../main/src/renderer/features/profiles/profiles-page-options");

function createWorkflow(overrides = {}) {
    const dialogs = [];
    const labels = new Proxy(
        { locale: () => "en" },
        {
            get(target, key) {
                return target[key] || (() => String(key));
            }
        }
    );
    const dependencies = {
        getLanguage: () => labels,
        moment: (value) => ({
            value,
            subtract() {
                return this;
            },
            isBefore() {
                return false;
            },
            locale() {
                return this;
            },
            from() {
                return "now";
            },
            format() {
                return "date";
            }
        }),
        yaml: { parse: () => ({}) },
        fs: {},
        path: { join: (...parts) => parts.join("/"), resolve: (value) => value, basename: (value) => value },
        electron: { clipboard: { readText: () => "" }, shell: {} },
        lodash: { debounce: (callback) => callback },
        CancelToken: class {},
        downloadProfile: async () => ({ success: true, targetIndex: 0 }),
        runUserScript() {},
        profileScriptType: "profile",
        scheduler: { add: () => "timer", stop() {} },
        confirmOpenExternal() {},
        cloneJson: (value) => value,
        showMessageBox: async (options) => {
            dialogs.push(options);
            return { response: 0 };
        },
        formatBytes: String,
        schedule: (callback) => callback(),
        ...overrides
    };
    return { workflow: createProfilesPageOptions(dependencies), dialogs };
}

function routeOperations(reviews = []) {
    return homeWorkflow({
        recheckRunningProfile(current) {
            assert.equal(current(), true);
            reviews.push(current);
        }
    }).homeOperations;
}

test("profile Run script menu follows the explicit context-script switch and preserves the default", () => {
    const { workflow } = createWorkflow();
    for (const enabled of [undefined, true, false]) {
        let items;
        const vm = {
            settings: { actionScriptsEnabled: enabled },
            profiles: [{ url: "https://fixture.test/profile.yaml" }],
            $menu: (menu) => {
                items = menu;
            }
        };
        workflow.methods.handleProfileRightClick.call(vm, { which: 3 }, vm.profiles[0], 0);
        assert.equal(items.find((item) => item.icon === "code").hide, enabled === false);
    }
});

test("Profiles page profile selection owns loading and failure recovery", async () => {
    const { workflow, dialogs } = createWorkflow();
    const selected = [];
    const page = {
        ...workflow.methods,
        loadingProfileIndex: [],
        pfs: { index: -1, files: Array.from({ length: 5 }, (_, index) => ({ time: `profile-${index}.yaml` })) },
        ...homeWorkflow({
            requestProfileSelection: (action) => action(),
            async refreshProfile() {
                throw new Error("invalid profile");
            }
        }),
        changeProfilesIndex(payload) {
            selected.push(payload);
            this.pfs.index = payload.index;
        }
    };

    await page.handleProfileClick(4);

    assert.deepEqual(page.loadingProfileIndex, []);
    assert.deepEqual(selected, []);
    assert.equal(page.pfs.index, -1);
    assert.equal(dialogs.length, 1);
    assert.equal(dialogs[0].detail, "profileCoreUnknown");
});

test("invalid or removed profile cards cannot reserve or change selection", async () => {
    const { workflow } = createWorkflow();
    const page = {
        ...workflow.methods,
        pfs: { files: [{ time: "one.yaml" }] },
        ...homeWorkflow({
            requestProfileSelection() {
                assert.fail("invalid card must not start an operation");
            }
        })
    };
    for (const index of [-1, 1, undefined, 0.5]) assert.equal(await page.handleProfileClick(index), false);
});

test("profile switching blocks manual reorder and deletion, including a confirmation opened before the operation", async () => {
    let confirm;
    const { workflow } = createWorkflow({
        showMessageBox: () =>
            new Promise((resolve) => {
                confirm = resolve;
            })
    });
    const parent = { proxyBusy: true };
    const page = {
        ...workflow.methods,
        ...homeWorkflow(parent),
        profileSwitchBlocked: true,
        dragSelectedName: "old",
        pfs: { index: 0, files: [{ time: "active" }] },
        changeProfiles() {
            assert.fail("reorder during apply");
        },
        changeProfilesIndex() {
            assert.fail("delete during apply");
        }
    };
    workflow.computed.profiles.set.call(page, []);
    page.handleDragStart();
    page.handleDragEnd();
    assert.equal(page.dragSelectedName, "");
    assert.equal(await page.handleDeleteProfile(0), false);
    parent.proxyBusy = false;
    const deleting = page.handleDeleteProfile(0);
    parent.proxyBusy = true;
    confirm({ response: 1 });
    await deleting;
});

test("Profiles page update delegates to the profile downloader and selects its result", async () => {
    const requests = [],
        selected = [];
    const { workflow } = createWorkflow({
        downloadProfile: async (request) => {
            requests.push(request);
            return { success: true, targetIndex: 3, targetTime: "new" };
        }
    });
    const page = {
        ...workflow.methods,
        profiles: [{}, {}, {}, { time: "new", url: "https://example.test/profile" }],
        switchProfile: async (index) => {
            selected.push(index);
            return true;
        },
        $alert() {
            throw new Error("unexpected alert");
        }
    };

    assert.equal(
        await page.updateConfig({
            url: "https://example.test/profile",
            headers: "x:y",
            cancelToken: "token",
            selectAfterUpdated: true
        }),
        true
    );
    assert.deepEqual(requests, [{ url: "https://example.test/profile", headersString: "x:y", cancelToken: "token" }]);
    assert.deepEqual(selected, [3]);
});

test("manual and bulk updates reapply the current profile even when select-after-update is disabled", async () => {
    const selected = [];
    const { workflow } = createWorkflow({
        downloadProfile: async ({ url }) => ({
            success: true,
            targetIndex: url.endsWith("active") ? 1 : 0,
            targetTime: url.endsWith("active") ? "active" : "other"
        })
    });
    const page = {
        ...workflow.methods,
        pfs: { index: 1 },
        profilesPath: "profiles",
        homeState: { profileActivation: { phase: "applied", directory: "profiles", runningTime: "active" } },
        settings: { selectAfterUpdated: false },
        profiles: [
            { time: "other", url: "https://fixture.test/other" },
            { time: "active", url: "https://fixture.test/active" }
        ],
        profileCancellations: {},
        switchProfile: async (index) => {
            selected.push(index);
            return true;
        },
        $alert() {
            assert.fail("unexpected error");
        }
    };
    assert.equal(await page.updateConfig({ url: "https://fixture.test/active" }), true);
    assert.deepEqual(selected, [1]);
    selected.length = 0;
    await page.handleUpdateAllProfiles();
    assert.deepEqual(selected, [1]);
});

test("an in-flight update cannot switch back to a profile the user has since left", async () => {
    let complete;
    const { workflow } = createWorkflow({
        downloadProfile: () =>
            new Promise((resolve) => {
                complete = resolve;
            })
    });
    const page = {
        ...workflow.methods,
        pfs: { index: 1 },
        profilesPath: "profiles",
        homeState: { profileActivation: { phase: "applied", directory: "profiles", runningTime: "active" } },
        profiles: [{ time: "other" }, { time: "active", url: "https://fixture.test/active" }],
        switchProfile() {
            assert.fail("must preserve current selection");
        }
    };
    const download = page.updateConfig({ url: "https://fixture.test/active" });
    page.pfs.index = 0;
    page.homeState.profileActivation.runningTime = "other";
    complete({ success: true, targetIndex: 1, targetTime: "active" });
    assert.equal(await download, true);
});

test("Profiles page reports rejected downloads instead of silently swallowing them", async () => {
    for (const language of [0, 1]) {
        const labels = createTranslator(language);
        const { workflow } = createWorkflow({
            getLanguage: () => labels,
            downloadProfile: async ({ url }) => {
                throw new Error(`network unavailable for ${url}`);
            }
        });
        const alerts = [];
        const page = { ...workflow.methods, $alert: (value) => alerts.push(value) };

        assert.equal(await page.updateConfig({ url: "https://example.test/profile" }), false);
        assert.deepEqual(alerts, [{ content: `${labels.profileDownloadFailed()} (CFW_PROFILE_DOWNLOAD_FAILED)` }]);
        assert.doesNotMatch(alerts[0].content, /network unavailable|example\.test/);
    }
});

test("Profiles page refresh returns its result and always releases the cancellation entry", async () => {
    const { workflow } = createWorkflow({
        CancelToken: class {
            constructor(executor) {
                executor(() => {});
            }
        }
    });
    const page = {
        ...workflow.methods,
        profileCancellations: {},
        settings: {},
        async updateConfig() {
            return true;
        },
        $alert() {
            throw new Error("unexpected alert");
        }
    };

    assert.equal(await page.updateSubscription({ url: "https://example.test/profile" }), true);
    assert.deepEqual(page.profileCancellations, {});
});

test("a cancelled refresh cannot delete the cancellation handle for a newer refresh of the same URL", async () => {
    const completions = [],
        cancelled = [];
    const { workflow } = createWorkflow({
        CancelToken: class {
            constructor(executor) {
                executor((reason) => cancelled.push(reason));
            }
        }
    });
    const page = {
        ...workflow.methods,
        profileCancellations: {},
        settings: {},
        updateConfig: () => new Promise((resolve) => completions.push(resolve)),
        $alert() {
            assert.fail("unexpected alert");
        }
    };
    const profile = { url: "https://example.invalid/profile" };
    const first = page.updateSubscription(profile);
    await page.updateSubscription(profile);
    assert.deepEqual(cancelled, [MANUAL_STOP]);
    const second = page.updateSubscription(profile);
    const currentCancel = page.profileCancellations[profile.url];
    completions[0](false);
    await first;
    assert.equal(page.profileCancellations[profile.url], currentCancel);
    completions[1](true);
    assert.equal(await second, true);
    assert.deepEqual(page.profileCancellations, {});
});

test("Profiles page paste waits for the Electron 44 clipboard promise", async () => {
    const { workflow } = createWorkflow({
        electron: {
            clipboard: { readText: async () => "https://example.test/profile" },
            shell: {}
        }
    });
    const page = { ...workflow.methods, inputFocus: true, subUrl: "" };

    await page.pasteURL();

    assert.equal(page.subUrl, "https://example.test/profile");
    assert.equal(page.inputFocus, true);
});

test("Profiles page paste restores focus when clipboard access fails", async () => {
    const error = new Error("clipboard unavailable");
    const { workflow } = createWorkflow({
        electron: {
            clipboard: {
                readText: async () => {
                    throw error;
                }
            },
            shell: {}
        }
    });
    const page = { ...workflow.methods, inputFocus: true, subUrl: "unchanged" };

    await assert.rejects(page.pasteURL(), error);

    assert.equal(page.subUrl, "unchanged");
    assert.equal(page.inputFocus, true);
});

test("Profiles page route lifecycle starts and permanently releases owned resources", async () => {
    const calls = [],
        cancellations = [];
    const { workflow } = createWorkflow({
        profileFiles: {
            watch() {
                calls.push(["watch"]);
                return {
                    close() {
                        calls.push(["unwatch"]);
                    }
                };
            },
            modificationTimes: async () => ({})
        },
        scheduler: {
            add(callback, interval) {
                calls.push(["add", interval]);
                return "timer-1";
            },
            stop(id) {
                calls.push(["stop", id]);
            }
        }
    });
    const page = {
        ...workflow.data(),
        ...workflow.methods,
        homeOperations: routeOperations(),
        profilesPath: "virtual-profiles",
        profileFilesDirectory: "virtual-profiles",
        pfs: { files: [{ time: "1.yml" }] },
        profileCancellations: { first: (reason) => cancellations.push(reason) }
    };
    workflow.beforeRouteEnter(null, null, (callback) => callback(page));
    await new Promise((resolve) => setImmediate(resolve));
    workflow.beforeRouteLeave.call(page, null, null, () => calls.push(["next"]));

    assert.deepEqual(calls, [["add", 60000], ["watch"], ["stop", "timer-1"], ["unwatch"], ["next"]]);
    assert.deepEqual(cancellations, []);
    workflow.beforeUnmount.call(page);
    assert.deepEqual(cancellations, [MANUAL_STOP]);
});

test("cached Profiles keeps an update cancellable across navigation and reapplies the selected file once", async () => {
    let finish;
    const selected = [];
    const { workflow } = createWorkflow({
        CancelToken: class {
            constructor(register) {
                register(() => assert.fail("navigation cancelled the download"));
            }
        },
        downloadProfile: () =>
            new Promise((resolve) => {
                finish = resolve;
            }),
        profileFiles: { modificationTimes: async () => ({}), watch: () => ({ close() {} }) }
    });
    const profiles = [{ time: "one.yaml", url: "https://fixture.test/one" }];
    const page = {
        ...workflow.data(),
        ...workflow.methods,
        profiles,
        settings: {},
        profileFilesDirectory: "virtual-profiles",
        profilesPath: "virtual-profiles",
        homeOperations: routeOperations(),
        homeState: { profileActivation: { phase: "applied", directory: "virtual-profiles", runningTime: "one.yaml" } },
        pfs: { files: profiles, index: 0 },
        switchProfile: (index) => {
            selected.push(index);
            return true;
        }
    };
    const enter = () => workflow.beforeRouteEnter(null, null, (callback) => callback(page));
    enter();
    const task = page.updateSubscription(profiles[0]);
    workflow.beforeRouteLeave.call(page, null, null, () => {});
    enter();
    assert.equal(typeof page.profileCancellations["one.yaml"], "function");
    finish({ success: true, targetTime: "one.yaml" });
    assert.equal(await task, true);
    assert.deepEqual(selected, [0]);
    assert.deepEqual(page.profileCancellations, {});
    workflow.beforeUnmount.call(page);
});

test("a completed import cannot recreate a monitor after route leave, and cached reentry gets a fresh owner", async () => {
    const reviews = [];
    let reads = 0,
        watches = 0,
        closed = 0,
        releaseImport;
    const { workflow } = createWorkflow({
        profileFiles: {
            modificationTimes: async () => ({ current: ++reads }),
            watch() {
                watches++;
                return {
                    close() {
                        closed++;
                    }
                };
            }
        }
    });
    const page = {
        ...workflow.data(),
        ...workflow.methods,
        homeOperations: routeOperations(reviews),
        profileFilesDirectory: "isolated-profiles",
        profilesPath: "isolated-profiles",
        pfs: { index: -1, files: [] }
    };
    workflow.beforeRouteEnter(null, null, (callback) => callback(page));
    await new Promise((resolve) => setImmediate(resolve));
    const imported = new Promise((resolve) => {
        releaseImport = resolve;
    }).then(() => page.refreshModificationTimes());
    workflow.beforeRouteLeave.call(page, null, null, () => {});
    assert.equal(reviews.length, 1);
    assert.equal(reviews[0](), false);
    const savedTimes = page.profileModificationTimes;
    releaseImport();
    assert.equal(await imported, false);
    assert.equal(reads, 1, "a route-specific refresh stays retired after leave");
    assert.equal(page.profileModificationTimes, savedTimes);
    workflow.beforeRouteEnter(null, null, (callback) => callback(page));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reads, 2);
    assert.equal(watches, 2);
    assert.equal(reviews.length, 2);
    assert.deepEqual(
        reviews.map((current) => current()),
        [false, true]
    );
    workflow.beforeUnmount.call(page);
    assert.equal(closed, 2);
    assert.equal(reviews[1](), false);
});

test("editor and file monitor reload only the known active profile, retaining a distinct startup selection", async () => {
    let changed;
    const calls = [];
    const { workflow } = createWorkflow({
        profileFiles: {
            modificationTimes: async () => ({}),
            watch(_folder, callback) {
                changed = callback;
                return { close() {} };
            }
        }
    });
    const page = {
        ...workflow.data(),
        ...workflow.methods,
        profileFilesDirectory: "profiles",
        profilesPath: "profiles",
        homeOperations: routeOperations(),
        homeState: { profileActivation: { phase: "unsaved", runningTime: "b.yaml", directory: "profiles" } },
        pfs: { index: 0, files: [{ time: "a.yaml" }, { time: "b.yaml" }] },
        switchProfile: async (...args) => calls.push(args)
    };
    workflow.beforeRouteEnter(null, null, (callback) => callback(page));
    await new Promise(setImmediate);
    for (const name of ["a.yaml", "b.yaml"]) {
        await changed(name);
        page.editProfileName = name;
        page.editDone();
    }
    assert.deepEqual(calls, [
        [1, true],
        [1, true]
    ]);
    page.homeState.profileActivation = { phase: "unknown", directory: "profiles" };
    await changed("a.yaml");
    page.editProfileName = "a.yaml";
    page.editDone();
    assert.equal(calls.length, 2);
    workflow.beforeUnmount.call(page);
});

test("quick navigation commits only the current accepted editor refresh before retiring its monitor", async () => {
    const { createRepositoryClients } = require("../../main/src/renderer/core/native/repository-client");
    for (const outcome of [
        "leave",
        "before-save",
        "queued",
        "replaced",
        "written",
        "external",
        "directory",
        "core",
        "unmount",
        "unknown"
    ]) {
        const calls = [];
        let listen, flush, release;
        const { profiles } = createRepositoryClients({
            getHome: () => "/home",
            ipcRenderer: {
                on(_channel, callback) {
                    listen = callback;
                },
                removeListener() {
                    listen = undefined;
                },
                async invoke(_channel, operation) {
                    if (operation === "write-profile" && outcome === "before-save")
                        await new Promise((resolve) => {
                            release = resolve;
                        });
                    return { ok: true, value: operation === "modification-times" ? {} : undefined };
                }
            }
        });
        const { workflow } = createWorkflow({
            profileFiles: profiles,
            lodash: {
                debounce: (callback) => () => {
                    flush = callback;
                }
            }
        });
        const page = {
            ...workflow.data(),
            ...workflow.methods,
            profilesPath: "dir",
            profileFilesDirectory: "dir",
            homeOperations: routeOperations(),
            homeState: {
                coreRunRevision: 2,
                profileActivation: { phase: "unsaved", runningTime: "b.yml", directory: "dir", coreRevision: 2 }
            },
            pfs: { index: 0, files: [{ time: "a.yml" }, { time: "b.yml" }] },
            switchProfile: async (...args) => calls.push(args)
        };
        workflow.beforeRouteEnter(null, null, (callback) => callback(page));
        await new Promise(setImmediate);
        if (outcome === "external") listen({}, "b.yml");
        else {
            const writing = profiles.writeProfile("dir", "b.yml", "{}", "editor");
            if (outcome === "before-save") {
                listen({}, "b.yml");
                await flush();
                assert.deepEqual(calls, [[1, true]]);
                release();
            }
            await writing;
            if (outcome !== "written") {
                page.editProfileName = "b.yml";
                page.editDone();
            }
        }
        if (outcome === "replaced") listen({}, "b.yml");
        if (outcome === "queued" || outcome === "replaced") await flush();
        if (outcome === "directory") page.profilesPath = "next";
        if (outcome === "core") page.homeState.coreRunRevision++;
        if (outcome === "unknown") page.homeState.profileActivation.phase = "unknown";
        if (outcome === "unmount") workflow.beforeUnmount.call(page);
        else workflow.beforeRouteLeave.call(page, null, null, () => calls.push("leave"));
        await flush?.();
        assert.deepEqual(
            calls,
            outcome === "before-save"
                ? [[1, true], [1, true], "leave"]
                : ["leave", "queued", "replaced"].includes(outcome)
                  ? [[1, true], "leave"]
                  : outcome === "unmount"
                    ? []
                    : ["leave"],
            outcome
        );
        assert.equal(listen, undefined);
    }
});

test("an obsolete application cannot claim a newer card or persist it through page callbacks", async () => {
    const { workflow } = createWorkflow();
    const writes = [],
        applied = [];
    const page = {
        ...workflow.methods,
        pfs: { index: -1, files: [{ time: "first.yaml" }, { time: "last.yaml" }] },
        settings: {},
        ...homeWorkflow({
            async refreshProfile({ candidate }) {
                const index = page.pfs.files.findIndex((item) => item.time === candidate.time);
                return new Promise((resolve) =>
                    writes.push(() => {
                        if (index === 0) return resolve({ success: false, superseded: true });
                        applied.push(index);
                        page.pfs.index = index;
                        resolve({ success: true });
                    })
                );
            }
        }),
        changeProfilesIndex() {
            assert.fail("the Profiles page cannot publish a selection before Core");
        }
    };
    const first = page.switchProfile(0);
    const last = page.switchProfile(1);
    writes[0]();
    await Promise.resolve();
    assert.deepEqual(applied, []);
    assert.equal(page.pfs.index, -1);
    writes[1]();
    assert.equal(await first, false);
    assert.equal(await last, true);
    assert.deepEqual(applied, [1]);
});

test("failed optional connection cleanup preserves a profile already accepted by Core", async () => {
    let reported = 0;
    const { workflow, dialogs } = createWorkflow({
        reportCleanupFailure: () => {
            reported++;
        }
    });
    const writes = [];
    const page = {
        ...workflow.methods,
        pfs: { index: -1, files: [{ time: "accepted.yaml" }] },
        settings: { connProfile: true },
        ...homeWorkflow({
            async refreshProfile({ candidate }) {
                assert.equal(candidate.time, "accepted.yaml");
                page.changeProfilesIndex({ index: 0 });
                return { success: true };
            }
        }),
        clashApi: {
            async closeConnections() {
                throw Error("offline cleanup");
            }
        },
        changeProfilesIndex({ index }) {
            writes.push(index);
            this.pfs.index = index;
        }
    };
    assert.equal(await page.switchProfile(0), true);
    assert.equal(page.pfs.index, 0);
    assert.deepEqual(writes, [0]);
    assert.deepEqual(dialogs, []);
    assert.equal(reported, 1);
});

test("editor and subscription refreshes preserve only the outstanding explicit selection intent", async () => {
    const entries = [
        { time: "a.yaml", url: "https://example.invalid/a" },
        { time: "b.yaml", url: "https://example.invalid/b" }
    ];
    const pending = { phase: "applying", pendingTime: "b.yaml" };
    for (const [status, expected] of [
        [pending, false],
        [{ ...pending, pendingRefresh: "running" }, true],
        [{ ...pending, pendingRefresh: "unconfirmed" }, true],
        [{ phase: "unsaved", runningTime: "b.yaml" }, true],
        [{ phase: "unconfirmed", runningTime: "b.yaml" }, true],
        [{ phase: "unknown", runningTime: "b.yaml" }, null],
        [{ ...pending, directory: "other" }, null],
        [{ ...pending, coreRevision: 2 }, null],
        [{ ...pending, pendingTime: undefined }, null]
    ]) {
        const calls = [];
        const { workflow } = createWorkflow({ downloadProfile: async () => ({ success: true, targetTime: "b.yaml" }) });
        const page = {
            ...workflow.data(),
            ...workflow.methods,
            profilesPath: "profiles",
            homeState: {
                coreRunRevision: 1,
                profileActivation: { directory: "profiles", coreRevision: 1, runningTime: "a.yaml", ...status }
            },
            settings: { selectAfterUpdated: false },
            profiles: entries,
            pfs: { index: 0, files: entries },
            switchProfile: async (index, refreshOnly) => {
                calls.push([index, refreshOnly]);
                return true;
            }
        };
        page.editProfileName = "b.yaml";
        page.editDone();
        await page.updateSubscription(entries[1]);
        assert.deepEqual(
            calls,
            expected === null
                ? []
                : [
                      [1, expected],
                      [1, expected]
                  ]
        );
        page.settings.selectAfterUpdated = true;
        await page.updateSubscription(entries[1]);
        assert.deepEqual(calls.at(-1), [1, false]);
        workflow.beforeUnmount.call(page);
    }
});
