"use strict";
const test = require("node:test"),
    assert = require("node:assert/strict");
const { GeneralConfigController } = require("../../main/src/renderer/features/clash-core/general-config-controller");
test("General boolean configuration owns admission while persistence and the UI busy state lag", async () => {
    let complete,
        entered,
        patches = 0;
    const gate = new Promise((resolve) => {
            complete = resolve;
        }),
        started = new Promise((resolve) => {
            entered = resolve;
        });
    const publications = [];
    const view = {
        clashPath: "home",
        confData: { other: 42 },
        isAllowLan: false,
        homeOperations: { runProxyOperation: (_name, action) => action() },
        clashApi: {
            patchConfig: async () => {
                patches++;
                return { status: 204 };
            }
        },
        setConfData: (value) => publications.push(value)
    };
    const owner = new GeneralConfigController(view, {
        path: { join: (...parts) => parts.join("/") },
        updateYaml: async () => {
            entered();
            await gate;
        }
    });
    const first = owner.toggleAllowLan();
    await started;
    view.allowLanLoading = false;
    await owner.toggleAllowLan();
    assert.equal(patches, 1);
    assert.deepEqual(publications, []);
    complete();
    await first;
    assert.deepEqual(publications, [{ data: { other: 42, "allow-lan": true } }]);
    assert.equal(view.allowLanLoading, false);
});
test("General autostart publishes its cache only after native acceptance and can retry a failed attempt", async () => {
    let reject,
        failures = 0;
    const gate = new Promise((_resolve, rejectFn) => {
            reject = rejectFn;
        }),
        saved = [];
    const view = { autoLaunch: false, autoLaunchLoading: false, $setAutoLaunch: () => gate };
    const owner = new GeneralConfigController(view, {
        cache: { put: (...args) => saved.push(args) },
        autoLaunchKey: "auto",
        reportAutoLaunchFailure: async () => {
            failures++;
        }
    });
    const first = owner.toggleAutoLaunch();
    assert.equal(view.autoLaunch, false);
    assert.deepEqual(saved, []);
    view.autoLaunchLoading = false;
    view.autoLaunchPending = false;
    assert.equal(await owner.toggleAutoLaunch(), undefined);
    reject(Error("native refusal"));
    assert.equal(await first, false);
    assert.equal(failures, 1);
    assert.deepEqual(saved, []);
    view.$setAutoLaunch = async () => {};
    assert.equal(await owner.toggleAutoLaunch(), true);
    assert.deepEqual(saved, [["auto", true]]);
    assert.equal(view.autoLaunch, true);
    assert.equal(view.autoLaunchLoading, false);
});
