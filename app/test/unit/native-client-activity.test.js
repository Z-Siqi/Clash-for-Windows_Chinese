"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createOperationActivity } = require("../../main/src/shared/core/native/operation-activity");
const { createExternalEditorClient } = require("../../main/src/renderer/core/native/external-editor-client");
const { createRepositoryClients } = require("../../main/src/renderer/core/native/repository-client");

test("external editor ownership lasts until the native response settles", async () => {
    let finish;
    const pending = new Promise((resolve) => {
        finish = resolve;
    });
    const activity = createOperationActivity();
    const editor = createExternalEditorClient({
        getHome: () => "/temporary",
        activity,
        ipcRenderer: { invoke: () => pending }
    });
    const editing = editor.edit("yaml", "rules: []");
    assert.equal(activity.isBusy(), true);
    assert.throws(() => activity.freeze(), { code: "CFW_PROFILE_ACTIVITY_BUSY" });
    finish("rules: [MATCH,DIRECT]");
    assert.equal(await editing, "rules: [MATCH,DIRECT]");
    assert.equal(activity.isBusy(), false);
});

test("asynchronous settings writes hold activity until confirmation and expose safe native failures", async () => {
    let finish;
    const pending = new Promise((resolve) => {
        finish = resolve;
    });
    const activity = createOperationActivity();
    const client = createRepositoryClients({
        getHome: () => "/temporary",
        activity,
        ipcRenderer: {
            invoke: async (channel, operation, request) => {
                assert.equal(channel, "cfw-repository");
                assert.equal(operation, "settings-save");
                assert.equal(request.home, "/temporary");
                return pending;
            }
        }
    }).settings;
    const writing = client.saveAsync("/temporary", { showNotifications: true });
    assert.equal(activity.isBusy(), true);
    finish({ ok: false, error: "Application repository operation failed", code: "CFW_SETTINGS_WRITE" });
    await assert.rejects(writing, { code: "CFW_SETTINGS_WRITE" });
    assert.equal(activity.isBusy(), false);
});

test("asynchronous settings reads publish profile language after loading the native snapshot", async () => {
    const languages = [];
    const client = createRepositoryClients({
        getHome: () => "/temporary",
        ipcRenderer: {
            invoke: async () => ({ ok: true, value: { language: 0, settings: { showNotifications: false } } })
        }
    }).settings;
    assert.deepEqual(await client.loadAsync("/temporary", (language) => languages.push(language)), {
        showNotifications: false
    });
    assert.deepEqual(languages, [0]);
});

test("settings reads preserve numeric, legacy string and locale preferences for caller normalization", async () => {
    for (const language of [0, 1, "0", "zh-CN", "en-US", null, undefined]) {
        const languages = [];
        const client = createRepositoryClients({
            getHome: () => "/temporary",
            ipcRenderer: {
                invoke: async () => ({ ok: true, value: { language, settings: {} } })
            }
        }).settings;
        await client.loadAsync("/temporary", (value) => languages.push(value));
        assert.deepEqual(languages, language == null ? [] : [language]);
    }
});
