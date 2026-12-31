"use strict";

if (!globalThis.crypto) globalThis.crypto = require("node:crypto").webcrypto;

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createProfilesPageOptions } = require("../../main/src/renderer/features/profiles/profiles-page-options");
const { ProfilesRepositoryClient } = require("../../main/src/renderer/core/native/repository-client");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");

function deferred() {
    let resolve;
    const promise = new Promise((done) => {
        resolve = done;
    });
    return { promise, resolve };
}

function fixture(profileFiles = {}, locale = 1) {
    const labels = createTranslator(locale);
    const dialogs = [];
    const workflow = createProfilesPageOptions({
        getLanguage: () => labels,
        showMessageBox: async (options) => {
            dialogs.push(options);
            return { response: 0 };
        },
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
    return { workflow, page, dialogs, labels };
}

test("text editor reports failed reads and unconfirmed saves once, without exposing the file", async (t) => {
    for (const locale of [0, 1])
        for (const mode of ["read", "write", "lost", "depart", "dismiss", "saved"])
            await t.test(`${locale} / ${mode}`, async () => {
                const calls = [];
                let disk = "private text";
                const files = new ProfilesRepositoryClient({
                    getHome: () => "private folder",
                    ipcRenderer: {
                        async invoke(_channel, operation, request) {
                            calls.push(operation);
                            if (operation === "read-profile" && mode !== "read") return { ok: true, value: disk };
                            if (operation === "write-profile" && ["saved", "lost"].includes(mode)) {
                                disk = request.source;
                                if (mode === "lost") throw Error("private reply");
                                return { ok: true };
                            }
                            if (mode === "depart") page.profilesPath = "another";
                            return { ok: false, error: "private io" };
                        }
                    }
                });
                const { page, dialogs, labels } = fixture(files, locale);
                if (mode === "dismiss")
                    page.$code = async () => {
                        throw Error("private cancel");
                    };
                await page.openProfile({ time: "private.yaml" });
                assert.deepEqual(
                    calls,
                    ["read", "dismiss"].includes(mode) ? ["read-profile"] : ["read-profile", "write-profile"]
                );
                assert.equal(disk, ["lost", "saved"].includes(mode) ? "private text edited" : "private text");
                if (["depart", "dismiss", "saved"].includes(mode)) return assert.deepEqual(dialogs, []);
                assert.equal(dialogs.length, 1);
                assert.deepEqual(dialogs[0], {
                    type: "warning",
                    message: mode === "read" ? labels.profileReadFailed() : labels.profileSaveUnconfirmed(),
                    buttons: mode === "read" ? [labels.ok()] : [labels.profileViewDraft(), labels.close()]
                });
                assert.doesNotMatch(JSON.stringify(dialogs), /private/);
            });
});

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
