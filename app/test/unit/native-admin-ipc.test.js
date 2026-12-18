"use strict";

const assert = require("node:assert/strict");
const path = require("node:path");

const root = path.resolve(__dirname, "../../..");
const { createNativeAdminClient } = require(path.join(root, "app/main/src/renderer/core/native/native-admin-client"));
const { registerNativeAdminIpc } = require(path.join(root, "app/main/src/main/entry/register-native-admin-ipc"));

async function run() {
    const invokes = [];
    const memoryFiles = new Map();
    let protocol = "2";
    let activeCore = null;
    let serviceIdentity = null;
    const redirected = new Map();
    const client = createNativeAdminClient({
        ipcRenderer: {
            invoke(...args) {
                invokes.push(args);
                return Promise.resolve(true);
            }
        },
        getBinaryPath: () => "C:\\package\\resources\\static\\files\\win\\x64\\mihomo-windows-amd64.exe",
        getClashPath: () => "C:\\Users\\tester\\.config\\clash",
        getFilesPath: () => "C:\\package\\resources\\static\\files"
    });
    await client.firewall.add();
    await client.service.install(0);
    assert.deepEqual(
        invokes.map((call) => call.slice(0, 3)),
        [
            ["native-admin", "firewall", "add"],
            ["native-admin", "service", "install"]
        ]
    );
    assert.equal(invokes[0][3].binaryPath.endsWith("mihomo-windows-amd64.exe"), true);
    assert.equal(invokes[1][3].method, 0);

    const handlers = new Map();
    const elevated = [];
    const ordinary = [];
    let holdElevation = false,
        releaseElevation;
    const mainWindow = { webContents: {} };
    registerNativeAdminIpc({
        ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
        app: {
            once() {},
            isPackaged: true,
            getPath(name) {
                if (name === "home") return "C:\\Users\\tester";
                if (name === "exe") return "C:\\package\\Clash for Windows.exe";
                if (name === "temp") return "C:\\Temp";
                throw new Error(`unexpected app path ${name}`);
            }
        },
        getMainWindow: () => mainWindow,
        getActiveCore: () => activeCore,
        fs: require("../fixtures/async-service-files").asyncServiceFiles({
            constants: require("node:fs").constants,
            realpathSync: (value) => redirected.get(value) || path.win32.resolve(value),
            existsSync: (file) => memoryFiles.has(file),
            readFileSync: (file) =>
                memoryFiles.has(file)
                    ? Buffer.from(memoryFiles.get(file))
                    : Buffer.from(
                          file.endsWith("core-hashes.json")
                              ? JSON.stringify({ cores: [{ name: "clash-win64.exe", sha256: "fixture" }] })
                              : "fixture"
                      ),
            writeFileSync: (file, content) => memoryFiles.set(file, content),
            renameSync(from, to) {
                memoryFiles.set(to, memoryFiles.get(from));
                memoryFiles.delete(from);
            },
            unlinkSync: (file) => memoryFiles.delete(file)
        }),
        path: path.win32,
        crypto: require("node:crypto"),
        childProcess: {
            execFile: (_file, _args, _options, callback) => callback(null, "S-1-5-21-123-456-789-1001"),
            exec(command, options, callback) {
                ordinary.push([command, options]);
                callback(null, "False", "");
            }
        },
        sudoPrompt: {
            exec(command, options, callback) {
                elevated.push([command, options]);
                if (holdElevation) {
                    releaseElevation = callback;
                    return;
                }
                callback(null, "", "");
            }
        },
        axios: {
            get: async () => ({ status: 200, headers: { "x-cfw-service-protocol": protocol }, data: serviceIdentity }),
            post: async () => ({ status: 200 })
        },
        platform: "win32",
        arch: "x64",
        resourcesPath: "C:\\package\\resources"
    });
    const handler = handlers.get("native-admin");
    const event = { sender: mainWindow.webContents };
    const base = {
        clashPath: "C:\\Users\\tester\\.config\\clash",
        filesPath: "C:\\package\\resources\\static\\files"
    };
    assert.equal(
        await handler(event, "firewall", "status", {
            ...base,
            binaryPath: "C:\\package\\resources\\static\\files\\win\\x64\\mihomo-windows-amd64.exe"
        }),
        false
    );
    assert.equal(ordinary.length, 1);
    assert.equal(elevated.length, 0);

    assert.equal(
        await handler(event, "firewall", "add", {
            ...base,
            binaryPath: "C:\\package\\resources\\static\\files\\win\\x64\\mihomo-windows-amd64.exe"
        }),
        false
    );
    assert.equal(elevated.length, 1);
    const firewallScript = Buffer.from(elevated[0][0].split("-EncodedCommand ")[1], "base64").toString("utf16le");
    assert.match(firewallScript, /New-NetFirewallRule/);

    activeCore = { serviceMode: true, binaryPath: invokes[0][3].binaryPath };
    await handler(event, "firewall", "add", { ...base, binaryPath: activeCore.binaryPath });
    const serviceFirewallScript = Buffer.from(elevated.pop()[0].split("-EncodedCommand ")[1], "base64").toString(
        "utf16le"
    );
    assert.ok(
        serviceFirewallScript.includes("C:\\Program Files\\Clash for Windows Service\\cores\\mihomo-windows-amd64.exe")
    );
    assert.ok(!serviceFirewallScript.includes("C:\\package\\resources"));
    const shortPackagedPath = "C:\\PACKAG~1\\resources\\static\\files\\win\\x64\\mihomo-windows-amd64.exe";
    redirected.set(shortPackagedPath, activeCore.binaryPath);
    activeCore = { ...activeCore, binaryPath: shortPackagedPath };
    await handler(event, "firewall", "add", { ...base, binaryPath: invokes[0][3].binaryPath });
    const aliasScript = Buffer.from(elevated.pop()[0].split("-EncodedCommand ")[1], "base64").toString("utf16le");
    assert.ok(aliasScript.includes("C:\\Program Files\\Clash for Windows Service\\cores\\mihomo-windows-amd64.exe"));
    const installedCore = "C:\\Program Files\\Clash for Windows Service\\cores\\mihomo-windows-amd64.exe";
    redirected.set(installedCore, "C:\\untrusted\\mihomo-windows-amd64.exe");
    await assert.rejects(
        handler(event, "firewall", "add", { ...base, binaryPath: invokes[0][3].binaryPath }),
        /Service core is redirected/
    );
    redirected.clear();
    activeCore = null;

    assert.equal(await handler(event, "service", "install", { ...base, method: 0 }), true);
    assert.equal(elevated.length, 2);
    assert.match(elevated[1][0], /schtasks \/create/);
    assert.match(elevated[1][0], /Clash Core Service/);
    assert.equal(await handler(event, "service", "install", base), true);
    assert.match(elevated[2][0], /schtasks \/create/);
    const installed = "C:\\Program Files\\Clash for Windows Service";
    for (const name of ["clash-core-service.ps1", "clash-core-service.cmd", "core-hashes.json", "service-config.json"])
        memoryFiles.set(path.win32.join(installed, name), "fixture");
    // Installation above created authenticated credentials in the fake filesystem.
    serviceIdentity = { running: true, core: "mihomo-windows-amd64.exe" };
    await handler(event, "firewall", "add", { ...base, binaryPath: invokes[0][3].binaryPath });
    const reopenedScript = Buffer.from(elevated.pop()[0].split("-EncodedCommand ")[1], "base64").toString("utf16le");
    assert.ok(
        reopenedScript.includes("C:\\Program Files\\Clash for Windows Service\\cores\\mihomo-windows-amd64.exe"),
        "a lightweight reopen resolves the authenticated helper identity"
    );
    serviceIdentity = null;
    protocol = undefined;
    assert.equal(await handler(event, "service", "need-update", base), true);
    protocol = "2";
    assert.equal(await handler(event, "service", "need-update", base), false);

    await assert.rejects(
        handler(event, "firewall", "add", {
            ...base,
            binaryPath: "C:\\Windows\\System32\\cmd.exe"
        }),
        /outside the packaged files directory/
    );
    await assert.rejects(
        handler({ sender: {} }, "service", "install", { ...base, method: 0 }),
        /did not originate from the main window/
    );
    await assert.rejects(
        handler(event, "service", "install", { ...base, method: 9 }),
        /Unsupported Windows Service Mode install method/
    );

    holdElevation = true;
    const first = handler(event, "service", "update", base);
    const failed = assert.rejects(first, /administrator operation failed/);
    for (const action of ["install", "update", "uninstall"]) {
        await assert.rejects(handler(event, "service", action, base), /already in progress/);
    }
    await new Promise((resolve) => setImmediate(resolve));
    holdElevation = false;
    releaseElevation(Error("elevation failed"));
    await failed;
    assert.equal(await handler(event, "service", "install", base), true);

    for (const name of ["clash-win-arm64.exe", "mihomo-windows-arm64.exe"]) {
        const binaryPath = path.win32.join(base.filesPath, "win", "arm64", name);
        for (const action of ["status", "add", "remove"]) {
            await assert.doesNotReject(handler(event, "firewall", action, { ...base, binaryPath }));
        }
    }
    await assert.rejects(
        handler(event, "firewall", "add", {
            ...base,
            binaryPath: path.win32.join(base.filesPath, "win", "arm64", "clash-windows-arm64.exe")
        }),
        /not an allowed packaged executable/
    );

    console.log("native administrator IPC smoke: PASS");
}

run().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
