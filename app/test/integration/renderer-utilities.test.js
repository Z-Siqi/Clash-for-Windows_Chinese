"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const crypto = require("node:crypto");
const BigNumber = require("../../main/node_modules/bignumber.js");
const yaml = require("../../main/node_modules/yaml");
const { createRendererUtilities } = require("../../main/src/renderer/entry/utilities");
const { installEditorLanguage } = require("../../main/src/renderer/features/renderer-ui/editor-language");

function utilities({ store, ipcRenderer, shell, Notification, updateConfig, storage = new Map(), locale = 0 }) {
    return createRendererUtilities({
        fs,
        path,
        yaml,
        crypto,
        BigNumber,
        store,
        ipcRenderer,
        shell,
        Notification,
        updateConfig,
        getLanguage: () => locale,
        cache: { get: (key) => storage.get(key), put: (key, value) => storage.set(key, value) },
        keys: { LAST_VERSION_CODE: "lastVersion" }
    });
}

test("Renderer utilities: confirmed links, notification click behavior and semantic DNS use production wiring", async () => {
    const calls = [],
        opened = [],
        notices = [];
    let response = 0,
        ready = false;
    const store = {
        state: { app: { settings: { showNotifications: false } } },
        getters: {
            clashApi: {
                isReady: () => ready,
                queryDns: async (...args) => {
                    calls.push(args);
                    return { data: { Answer: [] } };
                }
            }
        }
    };
    const api = utilities({
        store,
        ipcRenderer: {
            invoke: async (...args) => {
                calls.push(args);
                return { response };
            }
        },
        shell: { openExternal: (url) => opened.push(url) },
        Notification: class {
            constructor(title, options) {
                this.title = title;
                this.options = options;
                notices.push(this);
            }
        }
    });
    await api.confirmOpenExternal("https://example.com");
    assert.equal(opened.length, 0);
    assert.equal(calls[0][2].message, "您确定要打开此 URL?");
    response = 1;
    await api.confirmOpenExternal("https://example.com");
    assert.deepEqual(opened, ["https://example.com/"]);
    assert.equal(await api.confirmOpenExternal("http://lan.test/home"), false);
    store.state.app.settings.allowHttpExternalLinks = true;
    assert.equal(await api.confirmOpenExternal("http://lan.test/home"), true);
    assert.equal(opened.at(-1), "http://lan.test/home");
    store.state.app.settings.allowHttpExternalLinks = false;
    assert.equal(await api.confirmOpenExternal("http://lan.test/home"), false);
    assert.equal(await api.confirmOpenExternal("file:///C:/malware.exe"), false);
    assert.deepEqual(opened, ["https://example.com/", "http://lan.test/home"]);
    api.notify("disabled");
    assert.equal(notices.length, 0);
    store.state.app.settings.showNotifications = true;
    let clicked = 0;
    api.notify("title", "body", null, () => clicked++);
    notices[0].onclick();
    assert.deepEqual(calls.at(-1), ["window-control", "show"]);
    assert.equal(clicked, 1);
    const count = calls.length;
    api.notify("hidden", "", { hideWindowOnClick: true });
    notices[1].onclick();
    assert.equal(calls.length, count);
    await assert.rejects(api.queryDns("example.com", "A"), /not ready/);
    ready = true;
    assert.deepEqual(await api.queryDns("example.com", "A"), { Answer: [] });
    assert.deepEqual(calls.at(-1), ["example.com", "A"]);
});

test("Renderer utilities: value helpers and version cache use a restricted configuration writer", async (t) => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-ui-tools-"));
    t.after(() => fs.rmSync(home, { recursive: true, force: true }));
    const storage = new Map([["lastVersion", "old"]]);
    const writes = [];
    const api = utilities({
        store: { state: { app: { settings: {}, clashPath: home } } },
        storage,
        ipcRenderer: { invoke: async () => "current" },
        updateConfig: (...args) => writes.push(args)
    });
    assert.equal(await api.isNewVersion(), true);
    assert.equal(await api.isNewVersion(), true);
    assert.equal(storage.get("lastVersion"), "current");
    assert.equal(api.hashText("abc"), "900150983cd24fb0d6963f7d28e17f72");
    assert.equal(api.flattenValues({ first: "one", nested: { second: "two" } }), "one\ntwo");
    assert.equal(api.shortenText("123456789", 4), "12...89");
    assert.equal(api.formatBytes(2048), "2.00 KB");
    assert.equal(api.isPortInRange, undefined, "TCP port policy belongs to core/network/tcp-port");
    const file = path.join(home, "config.yaml");
    await api.updateYaml(file, "mixed-port", 12345);
    assert.deepEqual(writes, [["mixed-port", 12345]]);
    await assert.rejects(() => api.updateYaml(path.join(home, "arbitrary.yaml"), "mixed-port", 12345), /Unsupported/);
    await api.updateYaml(file, "mixed-port", 23456, 12345);
    await assert.rejects(
        () => api.updateYaml(path.join(home, "other", "config.yaml"), "mixed-port", 23456, 12345),
        /Unsupported/
    );
    assert.deepEqual(writes, [
        ["mixed-port", 12345],
        ["mixed-port", 23456, 12345]
    ]);
    assert.equal(api.removeDirectory, undefined);
});

test("Editor foundation: production bridge registers YAML completion, provider lenses, commands and scroll state", async () => {
    const providers = {},
        commands = {},
        calls = [],
        disposals = [];
    const registration = (name) => ({
        dispose() {
            disposals.push(name);
        }
    });
    let locale = 1;
    let fail = false;
    const monaco = {
        languages: {
            CompletionItemKind: { Snippet: 1, Keyword: 2 },
            CompletionItemInsertTextRule: { InsertAsSnippet: 4 },
            registerCompletionItemProvider: (language, provider) => {
                providers.completion = provider;
                assert.equal(language, "yaml");
                return registration("completion");
            },
            registerCodeLensProvider: (language, provider) => {
                providers.lens = provider;
                assert.equal(language, "yaml");
                return registration("lens");
            }
        },
        editor: {
            create() {},
            registerCommand: (name, handler) => {
                commands[name] = handler;
                return registration(name);
            }
        }
    };
    let core = "clash";
    const api = installEditorLanguage({
        monaco,
        getCoreType: () => core,
        hashText: () => "hash",
        showMessageBox: (options) => calls.push(options),
        providerFiles: { findCache: async () => "proxy", revealCache: async (hash) => calls.push(hash) },
        clipboard: { writeText: (value) => calls.push(value) },
        publicContent: {
            getSnippets: async (section) => {
                calls.push(section);
                if (fail) throw Error("offline");
                return { status: 200, data: { rule: { prefix: "MATCH", body: ["MATCH,${1:policy}"] } } };
            }
        },
        labels: require("../../main/src/shared/core/i18n/language").createTranslator(() => locale)
    });
    const model = {
        getValue: () => 'proxies:\n  - name: "node"\nrules:\n  ',
        getValueInRange() {
            return this.getValue();
        },
        getWordUntilPosition: () => ({ startColumn: 3, endColumn: 3 }),
        getLineCount: () => 1,
        getLineContent: () => 'url: "https://example.com/provider"'
    };
    const result = await providers.completion.provideCompletionItems(model, { lineNumber: 4, column: 3 });
    assert.equal(result.suggestions[0].insertText, "MATCH,${1|DIRECT,REJECT,GLOBAL,node|}");
    assert.ok(result.suggestions.some((item) => item.label === "node"));
    assert.equal(calls[0], "rules");
    fail = true;
    core = "mihomo";
    const offline = await providers.completion.provideCompletionItems(model, { lineNumber: 4, column: 3 });
    assert.ok(offline.suggestions.some((item) => item.label === "PASS-RULE"));
    assert.ok(offline.suggestions.some((item) => item.label === "node"));
    assert.ok(offline.suggestions.every((item) => item.kind === monaco.languages.CompletionItemKind.Keyword));
    const lenses = await providers.lens.provideCodeLenses(model);
    assert.equal(lenses.lenses[0].command.id, "openFile");
    const file = lenses.lenses[0].command.arguments[0];
    await commands.openFile(null, file);
    assert.equal(calls.at(-1), file);
    await commands.copyURLMD5(null, "hash");
    assert.equal(calls.at(-2), "hash.yaml");
    assert.equal(calls.at(-1).title, "MD5 Copied");
    locale = 0;
    await commands.copyURLMD5(null, "hash");
    assert.deepEqual(calls.at(-1), { title: "MD5 已复制", message: "MD5: hash" });
    api.saveScrollPosition("document", 84);
    assert.equal(api.getScrollPosition("document"), 84);
    assert.equal(api.getScrollPosition("new"), 0);
    api.dispose();
    api.dispose();
    assert.deepEqual(disposals, ["completion", "lens", "openFile", "copyURLMD5"]);
    const count = calls.length;
    await commands.openFile(null, file);
    await commands.copyURLMD5(null, "hash");
    assert.equal(calls.length, count);
    assert.equal(api.getScrollPosition("document"), 0);
});
