"use strict";
const test = require("node:test"),
    assert = require("node:assert/strict");
const { SettingsDirectoryWorkflow } = require("../../main/src/renderer/features/settings/directory-workflow");
const { createSettingsPageOptions } = require("../../main/src/renderer/features/settings/page-options");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const path = require("node:path");
function fixture(overrides = {}) {
    const calls = [];
    let retry;
    const view = {
        clashPath: "home",
        confData: {},
        homeState: { proxyBusy: false },
        homeOperations: {
            runProxyOperation: (_name, action) => action(),
            setServiceOperation: (value) => calls.push(["operation", value]),
            stopForProfileDirectory: async () => {
                calls.push(["stop"]);
                return true;
            },
            handlerRestartClash: async () => calls.push(["restart"]),
            restoreSystemProxy: async () => calls.push(["restore"]),
            setDirectoryRecoveryExit: (action) => {
                retry = action;
            }
        }
    };
    const dependencies = {
        path,
        client: {
            isBusy: () => false,
            prepare: async () => ({ token: "token" }),
            commit: async () => {
                throw Object.assign(Error("Previous settings could not be restored"), {
                    code: "CFW_PROFILE_DIRECTORY_ROLLBACK_FAILED"
                });
            },
            cancel: async () => calls.push(["cancel"])
        },
        confirmDirectory: async () => true,
        showBusy: async () => {},
        showFailure: async () => assert.fail("rollback failure requires recovery"),
        confirmRecoveryExit: async () => false,
        quit: async () => calls.push(["quit"]),
        ...overrides
    };
    return {
        view,
        dependencies,
        calls,
        owner: new SettingsDirectoryWorkflow(view, dependencies),
        retry: () => retry()
    };
}
test("uncertain settings retain the barrier after cancel and a repeated explicit Exit action can finish recovery", async () => {
    const f = fixture();
    assert.equal(await f.owner.restart("next", false, true), false);
    assert.deepEqual(f.calls, [["operation", "restarting"], ["stop"], ["operation", "recovery"]]);
    f.view.homeState.proxyBusy = true;
    f.owner.retire();
    f.dependencies.confirmRecoveryExit = async () => {
        throw Error("dialog dismissed");
    };
    assert.equal(await f.retry(), false);
    assert.equal(
        f.calls.some((call) => call[0] === "quit"),
        false
    );
    f.dependencies.confirmRecoveryExit = async (code) => {
        assert.equal(code, "CFW_PROFILE_DIRECTORY_ROLLBACK_FAILED");
        return true;
    };
    assert.equal(await f.retry(), true);
    assert.equal(await f.retry(), true);
    assert.equal(f.calls.filter((call) => call[0] === "quit").length, 1);
    assert.equal(
        f.calls.some((call) => ["cancel", "restart", "restore"].includes(call[0])),
        false
    );
});
test("recovery Exit prompts coalesce and a failed native quit remains retryable", async () => {
    const f = fixture();
    await f.owner.restart("next", false, true);
    let complete,
        dialogs = 0;
    const gate = new Promise((resolve) => {
        complete = resolve;
    });
    f.dependencies.confirmRecoveryExit = () => {
        dialogs++;
        return gate;
    };
    f.dependencies.quit = async () => {
        throw Error("native refusal");
    };
    const first = f.retry();
    assert.equal(f.retry(), first);
    assert.equal(dialogs, 1);
    complete(true);
    assert.equal(await first, false);
    f.dependencies.confirmRecoveryExit = async () => true;
    f.dependencies.quit = async () => f.calls.push(["quit"]);
    assert.equal(await f.retry(), true);
    assert.equal(f.calls.filter((call) => call[0] === "quit").length, 1);
});
test("directory confirmation admission retires on route leave before reserving native persistence", async () => {
    let complete,
        confirmations = 0;
    const gate = new Promise((resolve) => {
        complete = resolve;
    });
    const f = fixture({
        confirmDirectory: () => {
            confirmations++;
            return gate;
        }
    });
    f.dependencies.client.prepare = async () => assert.fail("retired confirmation cannot prepare a directory");
    const first = f.owner.restart("next");
    assert.equal(await f.owner.restart("next"), false);
    assert.equal(confirmations, 1);
    f.owner.retire();
    complete(true);
    assert.equal(await first, false);
    assert.deepEqual(f.calls, []);
});
test("Settings recovery dialog defaults to Cancel and invokes APP quit only for the explicit Exit response", async () => {
    const f = fixture(),
        labels = createTranslator(1),
        dialogs = [],
        invoked = [];
    let response = 1,
        retry;
    f.view.homeOperations.setDirectoryRecoveryExit = (action) => {
        retry = action;
    };
    const page = createSettingsPageOptions({
        Vuex: { mapState: () => ({}), mapGetters: () => ({}), mapMutations: () => ({}), mapActions: () => ({}) },
        path,
        getLanguage: () => labels,
        profileDirectory: f.dependencies.client,
        electron: { ipcRenderer: { invoke: async (...args) => invoked.push(args) } },
        showMessageBox: async (options) => {
            dialogs.push(options);
            return { response };
        }
    });
    const view = { ...f.view, ...page.methods };
    assert.equal(await view.restartWithProfileDirectory("next", false, true), false);
    assert.deepEqual(invoked, []);
    const dialog = dialogs[0];
    assert.deepEqual(dialog.buttons, [labels.exitApplication(), labels.cancel()]);
    assert.equal(dialog.defaultId, 1);
    assert.equal(dialog.cancelId, 1);
    assert.equal(dialog.detail, "CFW_PROFILE_DIRECTORY_ROLLBACK_FAILED");
    response = 0;
    assert.equal(await retry(), true);
    assert.deepEqual(invoked, [["app", "quit"]]);
});
