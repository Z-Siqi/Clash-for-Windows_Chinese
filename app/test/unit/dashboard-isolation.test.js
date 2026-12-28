"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");
const { verifyDocumentIsolation } = require("../fixtures/electron-security-smoke/document-isolation");

const file = path.resolve(__dirname, "../../main/src/preload/dashboard.js");

function dashboard({
    strings = false,
    page = {},
    sandboxed = true,
    contextIsolated = true,
    node = false,
    invalid = false
} = {}) {
    const events = new Map();
    const ipcRenderer = {};
    let reads = 0;
    const context = vm.createContext(
        {
            document: {
                createElement: () => ({ remove() {} }),
                head: { appendChild() {} },
                addEventListener: (name, handler) => events.set(name, handler)
            },
            addEventListener: (name, handler) => events.set(name, handler),
            ...(node ? { require() {} } : {})
        },
        { codeGeneration: { strings } }
    );
    const webFrame = {
        setIsolatedWorldInfo() {},
        executeJavaScript: async (source) => (typeof page === "function" ? page() : vm.runInNewContext(source, page))
    };
    if (invalid)
        context.Function = () => {
            throw new TypeError("unexpected error");
        };
    const adapter = {
        webFrame,
        get ipcRenderer() {
            reads++;
            return ipcRenderer;
        }
    };
    // Electron supplies require and process as preload parameters, not page globals.
    const run = vm.compileFunction(fs.readFileSync(file, "utf8"), ["require", "process"], { parsingContext: context });
    run(() => adapter, { sandboxed, contextIsolated });
    return {
        host: context.__CFW_HOST__,
        ipcRenderer,
        reads: () => reads,
        loaded: () => events.get("DOMContentLoaded")(),
        retire: () => events.get("pagehide")()
    };
}

test("the private host withholds IPC until the current document passes every isolation check", async () => {
    const f = dashboard();
    assert.equal(f.reads(), 0);
    assert.equal(f.host.electron, undefined);
    await f.loaded();
    assert.equal(await f.host.verified, true);
    assert.equal(f.host.electron.ipcRenderer, f.ipcRenderer);
    assert.ok(Object.isFrozen(f.host.electron));
    f.retire();
    assert.equal(f.host.electron, undefined);
});

test("unrestricted strings, exposed modules, unsafe preferences or an ambiguous page refuse private IPC", async () => {
    for (const input of [
        { strings: true },
        { node: true },
        { sandboxed: false },
        { contextIsolated: false },
        { invalid: true },
        { page: { require: () => {} } },
        { page: { process: {} } },
        { page: { __CFW_HOST__: {} } },
        { page: { __static: "fixture" } },
        { page: { __CFW_MONACO__: {} } },
        { page: () => 1 },
        { page: () => Promise.reject(Error("retired")) }
    ]) {
        const f = dashboard(input);
        await f.loaded();
        assert.equal(await f.host.verified, false);
        assert.equal(f.reads(), 0);
        assert.equal(f.host.electron, undefined);
    }
});

test("a retired page cannot acquire the private host from a late check", async () => {
    let finish;
    const f = dashboard({ page: () => new Promise((resolve) => (finish = resolve)) });
    const pending = f.loaded();
    f.retire();
    finish(true);
    await pending;
    assert.equal(await f.host.verified, false);
    assert.equal(f.reads(), 0);
    assert.equal(f.host.electron, undefined);
});

test("the stock smoke checks each document even if the preload reported success", async () => {
    const report = { rendererSandboxed: true, verified: true };
    let strings = false;
    const contents = {
        getLastWebPreferences: () => ({ sandbox: true, contextIsolation: true }),
        executeJavaScript: (code) => vm.runInNewContext(code),
        executeJavaScriptInIsolatedWorld(world, [{ code }]) {
            assert.equal(world, 999);
            return vm.runInNewContext(code, { __CFW_HOST__: report }, { contextCodeGeneration: { strings } });
        }
    };
    const first = await verifyDocumentIsolation(contents);
    assert.ok(first.nodeModulesBlocked && first.rendererSandboxed && first.isolatedEvalBlocked);
    strings = true;
    await assert.rejects(verifyDocumentIsolation(contents), /isolatedEvalBlocked/);
    strings = false;
    report.verified = false;
    await assert.rejects(verifyDocumentIsolation(contents), /preloadVerified/);
    report.verified = true;
    assert.deepEqual(await verifyDocumentIsolation(contents), first);
});
