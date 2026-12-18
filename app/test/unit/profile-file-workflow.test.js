"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createServerPageWorkflow } = require("../../main/src/renderer/features/profiles/server-page-workflow");

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

function fixture(profileFiles = {}) {
    const labels = new Proxy({}, { get: (_target, key) => () => String(key) });
    const workflow = createServerPageWorkflow({
        labels,
        getLanguage: () => labels,
        profileFiles,
        moment: () => ({}),
        scheduler: {
            add() {
                return "clock";
            },
            stop() {}
        },
        lodash: { debounce: (callback) => callback }
    });
    const page = {
        ...workflow.methods,
        profilesPath: "first-folder",
        settings: { editorFontSize: 14 },
        pfs: { index: -1, files: [] },
        $code: async ({ code }) => ({ code: `${code} edited` })
    };
    return { workflow, page };
}

test("a profile read cannot open an editor or write into a newly selected directory", async () => {
    const reading = deferred();
    const writes = [],
        editors = [];
    const { page } = fixture({
        readProfile: () => reading.promise,
        writeProfile: (...args) => {
            writes.push(args);
        }
    });
    page.$code = async (options) => {
        editors.push(options);
        return { code: "edited" };
    };
    const operation = page.openProfile({ time: "one.yml" });
    page.profilesPath = "second-folder";
    reading.resolve("original");
    await operation;
    assert.deepEqual(editors, []);
    assert.deepEqual(writes, []);
});

test("a directory change while editing cannot publish accepted text into either directory", async () => {
    const editor = deferred(),
        opened = deferred();
    const writes = [];
    const { page } = fixture({
        readProfile: async () => "original",
        writeProfile: (...args) => {
            writes.push(args);
        }
    });
    page.$code = () => {
        opened.resolve();
        return editor.promise;
    };
    const operation = page.openProfile({ time: "one.yml" });
    await opened.promise;
    page.profilesPath = "second-folder";
    editor.resolve({ code: "edited" });
    await operation;
    assert.deepEqual(writes, []);
});
