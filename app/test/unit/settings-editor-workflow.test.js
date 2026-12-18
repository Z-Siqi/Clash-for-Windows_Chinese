"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { SettingsEditorWorkflow } = require("../../main/src/renderer/features/settings/editor-workflow");

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

test("retiring a settings editor prevents a late internal result from saving", async () => {
    const result = deferred();
    const writes = [];
    const view = {
        settings: { headersText: "old" },
        homeState: {},
        isEditingExternal: false,
        $code: () => result.promise,
        patchSettings: async (request) => writes.push(request),
        reportSettingsSaveFailure: async () => {}
    };
    const owner = new SettingsEditorWorkflow(view, { edit: async () => "", cancel() {} });
    const pending = owner.edit("headersText");
    assert.equal(await owner.edit("headersText"), false);
    owner.retire();
    owner.resume();
    result.resolve({ code: "new" });
    assert.equal(await pending, false);
    assert.deepEqual(writes, []);
});

test("external editing is cancelled on retirement and a busy proxy blocks saving", async () => {
    const result = deferred();
    let cancelled = 0;
    const writes = [];
    const view = {
        settings: { editor: 1, bypassText: "old" },
        homeState: { proxyBusy: false },
        isEditingExternal: false,
        $code: async () => ({}),
        patchSettings: async (request) => writes.push(request),
        reportSettingsSaveFailure: async () => {}
    };
    const owner = new SettingsEditorWorkflow(view, {
        edit: () => result.promise,
        cancel() {
            cancelled++;
        }
    });
    const pending = owner.edit("bypassText");
    assert.equal(view.isEditingExternal, true);
    owner.retire();
    assert.equal(cancelled, 1);
    result.resolve("new");
    assert.equal(await pending, false);
    assert.equal(view.isEditingExternal, false);
    owner.resume();
    view.homeState.proxyBusy = true;
    assert.equal(await owner.edit("bypassText"), false);
    assert.deepEqual(writes, []);
});
