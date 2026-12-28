"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");
const { registerNavigationIpc } = require("../../main/src/main/features/navigation/register-navigation-ipc");
const { registerPublicContentIpc } = require("../../main/src/main/features/network/register-public-content-ipc");

test("native navigation authorizes the dashboard frame and rejects executable URLs and arbitrary folders", async (t) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "cfw-navigation-"));
    t.after(() => fs.rmSync(root, { recursive: true, force: true }));
    const home = path.join(root, ".config", "clash"),
        portable = path.join(root, "data"),
        gui = path.join(root, "gui");
    await fs.promises.mkdir(home, { recursive: true });
    await fs.promises.mkdir(portable);
    const handlers = {},
        calls = [],
        owner = { mainFrame: {} };
    registerNavigationIpc({
        ipcMain: {
            handle: (name, callback) => {
                handlers[name] = callback;
            }
        },
        getMainWindow: () => ({ webContents: owner }),
        app: { getPath: (name) => ({ home: root, exe: path.join(root, "app.exe"), userData: gui })[name] },
        path,
        fs,
        shell: {
            openExternal: (value) => calls.push(value),
            openPath: (value) => {
                calls.push(value);
                return value === fs.realpathSync(home) ? "" : "native error";
            },
            showItemInFolder: (value) => calls.push(value)
        }
    });
    const event = { sender: owner, senderFrame: owner.mainFrame };
    assert.throws(
        () => handlers["external-navigation"]({ ...event, senderFrame: {} }, "https://example.invalid"),
        /sender/
    );
    for (const url of ["file:///tmp/app.exe", "javascript:alert(1)", "http://remote.invalid"])
        assert.throws(() => handlers["external-navigation"](event, url), /Unsupported/);
    handlers["external-navigation"](event, "https://example.invalid/docs");
    handlers["external-navigation"](event, "http://127.0.0.1:9090/ui");
    assert.throws(() => handlers["application-folder"](event, "home", "/unrelated"), /Unsupported/);
    assert.equal(await handlers["application-folder"](event, "home", home), "");
    assert.equal(await handlers["application-folder"](event, "home", portable), "native error");
    handlers["application-folder"](event, "gui");
    assert.deepEqual(calls, [
        "https://example.invalid/docs",
        "http://127.0.0.1:9090/ui",
        fs.realpathSync(home),
        fs.realpathSync(portable),
        gui
    ]);
});

test("public content exposes only fixed hosts and snippet identities, bounded responses and no redirects", async () => {
    const owner = { mainFrame: {} },
        calls = [];
    let handler;
    registerPublicContentIpc({
        ipcMain: {
            handle(_name, callback) {
                handler = callback;
            }
        },
        getMainWindow: () => ({ webContents: owner }),
        axios: {
            async get(url, options) {
                calls.push({ url, options });
                return { status: 200, data: {} };
            }
        }
    });
    const event = { sender: owner, senderFrame: owner.mainFrame };
    await assert.rejects(handler({ ...event, senderFrame: {} }, "update"), /sender/);
    await assert.rejects(handler(event, "https://unrelated.invalid"), /Unsupported/);
    for (const section of ["../secret", "//unrelated.invalid", "rules?query=1"])
        await assert.rejects(handler(event, "snippets", section), /Unsupported/);
    await handler(event, "snippets", "rules");
    await handler(event, "update");
    await handler(event, "ads");
    assert.equal(calls.length, 3);
    for (const { url, options } of calls) {
        assert.equal(new URL(url).hostname, "raw.githubusercontent.com");
        assert.equal(options.maxRedirects, 0);
        assert.equal(options.maxContentLength, 2097152);
        assert.equal(options.timeout, 20000);
        assert.equal(options.headers, undefined);
    }
});

test("browser HTTP compatibility is checked by the host and revocation takes effect on the next open", async () => {
    let handler,
        enabled = false;
    const owner = { mainFrame: {} },
        opened = [];
    registerNavigationIpc({
        ipcMain: {
            handle(name, callback) {
                if (name === "external-navigation") handler = callback;
            }
        },
        app: { getPath: (name) => ({ home: "/fixture", exe: "/app/app.exe", userData: "/gui" })[name] },
        path: path.posix,
        fs,
        getMainWindow: () => ({ webContents: owner }),
        allowExternalHttp: () => enabled,
        shell: { openExternal: (url) => opened.push(url) }
    });
    const event = { sender: owner, senderFrame: owner.mainFrame };
    assert.throws(() => handler(event, "http://lan.test/home"), /Unsupported/);
    enabled = true;
    handler(event, "http://lan.test/home");
    assert.deepEqual(opened, ["http://lan.test/home"]);
    assert.throws(() => handler({ ...event, senderFrame: {} }, "http://lan.test/home"), /sender/);
    for (const url of ["file:///tmp/tool", "javascript:alert(1)", "clash://install"])
        assert.throws(() => handler(event, url), /Unsupported/);
    enabled = false;
    assert.throws(() => handler(event, "http://lan.test/home"), /Unsupported/);
});

test("public content capacity recovers after a failed read without exposing transport diagnostics", async () => {
    const { PublicContentService } = require("../../main/src/main/features/network/register-public-content-ipc");
    const owner = { mainFrame: {} },
        event = { sender: owner, senderFrame: owner.mainFrame },
        completions = [];
    const service = new PublicContentService({
        getMainWindow: () => ({ webContents: owner }),
        axios: { get: () => new Promise((resolve, reject) => completions.push({ resolve, reject })) }
    });
    const pending = Array.from({ length: 16 }, () => service.execute(event, "update"));
    await assert.rejects(service.execute(event, "update"), /busy/);
    completions[0].reject(Error("private transport diagnostic"));
    await assert.rejects(pending[0], /^Error: Public content request failed$/);
    const retry = service.execute(event, "update");
    assert.equal(completions.length, 17);
    for (const entry of completions.slice(1)) entry.resolve({ status: 200, data: {} });
    assert.equal((await Promise.all([...pending.slice(1), retry])).length, 16);
});
