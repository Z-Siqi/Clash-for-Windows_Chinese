"use strict";

const { homeWorkflow } = require("../fixtures/home-workflow");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
    createServerPageWorkflow,
    MANUAL_STOP
} = require("../../main/src/renderer/features/profiles/server-page-workflow");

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
        labels,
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
    return { workflow: createServerPageWorkflow(dependencies), dialogs };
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

test("server page profile selection owns loading and failure recovery", async () => {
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
    assert.deepEqual(selected, [{ index: 4 }, { index: -1 }]);
    assert.equal(dialogs.length, 1);
    assert.equal(dialogs[0].detail, "invalid profile");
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

test("server page update delegates to the profile downloader and selects its result", async () => {
    const requests = [],
        selected = [];
    const { workflow } = createWorkflow({
        downloadProfile: async (request) => {
            requests.push(request);
            return { success: true, targetIndex: 3 };
        }
    });
    const page = {
        ...workflow.methods,
        switchProfile: async (index) => {
            selected.push(index);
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
        downloadProfile: async ({ url }) => ({ success: true, targetIndex: url.endsWith("active") ? 1 : 0 })
    });
    const page = {
        ...workflow.methods,
        pfs: { index: 1 },
        settings: { selectAfterUpdated: false },
        profiles: [{ url: "https://fixture.test/other" }, { url: "https://fixture.test/active" }],
        profileCancellations: {},
        switchProfile: async (index) => selected.push(index),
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
        switchProfile() {
            assert.fail("must preserve current selection");
        }
    };
    const download = page.updateConfig({ url: "https://fixture.test/active" });
    page.pfs.index = 0;
    complete({ success: true, targetIndex: 1 });
    assert.equal(await download, true);
});

test("server page reports rejected downloads instead of silently swallowing them", async () => {
    const error = new Error("network unavailable");
    const { workflow } = createWorkflow({
        downloadProfile: async () => {
            throw error;
        }
    });
    const alerts = [];
    const page = { ...workflow.methods, $alert: (value) => alerts.push(value) };

    assert.equal(await page.updateConfig({ url: "https://example.test/profile" }), false);
    assert.deepEqual(alerts, [{ content: "network unavailable" }]);
});

test("server page refresh returns its result and always releases the cancellation entry", async () => {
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

    assert.equal(await page.refreshProfile({ url: "https://example.test/profile" }), true);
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
    const first = page.refreshProfile(profile);
    await page.refreshProfile(profile);
    assert.deepEqual(cancelled, [MANUAL_STOP]);
    const second = page.refreshProfile(profile);
    const currentCancel = page.profileCancellations[profile.url];
    completions[0](false);
    await first;
    assert.equal(page.profileCancellations[profile.url], currentCancel);
    completions[1](true);
    assert.equal(await second, true);
    assert.deepEqual(page.profileCancellations, {});
});

test("server page paste waits for the Electron 44 clipboard promise", async () => {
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

test("server page paste restores focus when clipboard access fails", async () => {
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

test("server page route lifecycle starts and permanently releases owned resources", async () => {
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
        pfs: { files: profiles, index: 0 },
        switchProfile: (index) => selected.push(index)
    };
    const enter = () => workflow.beforeRouteEnter(null, null, (callback) => callback(page));
    enter();
    const task = page.refreshProfile(profiles[0]);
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
    const savedTimes = page.profileModificationTimes;
    releaseImport();
    assert.equal(await imported, false);
    assert.equal(reads, 1, "a route-specific refresh stays retired after leave");
    assert.equal(page.profileModificationTimes, savedTimes);
    workflow.beforeRouteEnter(null, null, (callback) => callback(page));
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(reads, 2);
    assert.equal(watches, 2);
    workflow.beforeUnmount.call(page);
    assert.equal(closed, 2);
});

test("selection persistence yields without applying an obsolete card to Core", async () => {
    const { workflow } = createWorkflow();
    const writes = [],
        applied = [];
    const page = {
        ...workflow.methods,
        pfs: { index: -1, files: [{ time: "first.yaml" }, { time: "last.yaml" }] },
        settings: {},
        ...homeWorkflow({
            async refreshProfile() {
                applied.push(page.pfs.index);
                return { success: true };
            }
        }),
        changeProfilesIndex({ index }) {
            return new Promise((resolve) =>
                writes.push(() => {
                    this.pfs.index = index;
                    resolve();
                })
            );
        }
    };
    const first = page.switchProfile(0);
    const last = page.switchProfile(1);
    writes[0]();
    await Promise.resolve();
    assert.deepEqual(applied, []);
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
            async refreshProfile() {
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
