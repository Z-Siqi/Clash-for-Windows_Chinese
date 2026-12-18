"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { ScriptTestSession } = require("../../main/src/renderer/features/renderer-ui/script-test-session");

test("script test results belong to the latest request and current dialog", async () => {
    const pending = [],
        messages = [],
        saved = [];
    let dialog = {};
    const view = {
        editorCode: { getValue: () => "script" },
        metadata: {},
        isLoading: false,
        currentDialog: () => dialog,
        clashApi: { runScript: () => new Promise((resolve, reject) => pending.push({ resolve, reject })) }
    };
    const session = new ScriptTestSession({
        cache: { put: (...args) => saved.push(args) },
        key: "script",
        labels: () => ({ scriptTestResult: ({ result }) => result, failWithError: () => "failed " }),
        showMessageBox: (message) => messages.push(message)
    });
    const first = session.run(view),
        second = session.run(view);
    pending[0].reject(Error("obsolete"));
    await first;
    assert.equal(view.isLoading, true);
    pending[1].resolve({ data: { result: "current" } });
    await second;
    assert.deepEqual(messages, [{ type: "none", message: "current" }]);
    assert.equal(view.isLoading, false);
    const closed = session.run(view);
    dialog = null;
    pending[2].resolve({ data: { result: "closed" } });
    await closed;
    assert.equal(messages.length, 1);
    assert.equal(saved.length, 3);
});
