"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const originalLoad = Module._load;
let childProcess, fixtureLoad;
try {
    ({ childProcess } = require("../fixtures/electron-security-smoke/native-boundaries"));
    fixtureLoad = Module._load;
} finally {
    // The fixture's interception belongs only to the controlled Electron app.
    Module._load = originalLoad;
}
const { createProfileNetworkEffects } = require("../../main/src/shared/features/network/profile-network-effects");
const { createProfileApplication } = require("../../main/src/renderer/features/profiles/profile-application");
const { DEFAULT_YAML_MIXIN } = require("../../main/src/shared/core/config/mixin-defaults");
const yaml = require("../../main/node_modules/yaml");
const path = require("node:path");

test("stock-runtime native interception covers all moved host processes and both Node builtin spellings", () => {
    for (const owner of ["main/entry", "main/features/network", "workers/utility", "shared/features/network"]) {
        for (const request of ["child_process", "node:child_process"]) {
            const parent = { filename: `C:/fixture/resources/app.asar/src/${owner}/probe.js` };
            assert.equal(fixtureLoad.call(Module, request, parent, false), childProcess, `${owner}: ${request}`);
        }
    }
    assert.throws(
        () =>
            fixtureLoad
                .call(Module, "dhcp", { filename: "C:/fixture/resources/app.asar/src/main/entry/probe.js" }, false)
                .createServer(),
        /DHCP is unavailable/
    );
});

test("GUI fake core follows spawn and termination events without launching a native process", async () => {
    const child = childProcess.spawn();
    const events = [];
    child.on("spawn", () => events.push("spawn"));
    child.on("exit", () => events.push("exit"));
    child.on("close", () => events.push("close"));
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(child.pid > 0);
    assert.deepEqual(events, ["spawn"]);
    assert.equal(child.kill(), true);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(events, ["spawn", "exit", "close"]);
    assert.equal(child.stdout.writableEnded, true);
    assert.equal(child.stderr.writableEnded, true);
    assert.equal(child.kill(), false);
});

test("Windows smoke's default YAML Mixin sees a confirmed fake TAP and applies without an error dialog", async () => {
    const effects = createProfileNetworkEffects({ childProcess, sleep: async () => {} });
    assert.equal(
        await effects.hasTap(),
        true,
        "empty netsh output would reject the default :53 Mixin as unknown TAP state"
    );
    let submitted,
        starts = 0;
    const apply = createProfileApplication({
        path,
        yaml,
        platform: "win32",
        readProfileSource: async () => "rules: []\n",
        clashApi: {
            async putConfig({ payload }) {
                submitted = yaml.parse(payload);
                return { status: 204 };
            }
        },
        effects: {
            hasTap: () => effects.hasTap(),
            detectInterface: async () => "Fixture Ethernet",
            setPayload() {},
            setProvidersVisible() {},
            resetDns: async () => {},
            startTap: async () => {
                starts++;
            },
            stopTap: async () => {}
        }
    });
    const result = await apply({
        profiles: { index: 0, files: [{ time: "local.yaml" }] },
        profilesPath: "virtual",
        settings: { proxyCore: "mihomo", legacyTapMode: "mixin", mixinType: 0, mixinText: DEFAULT_YAML_MIXIN },
        mixinEnabled: true
    });
    assert.equal(result.success, true, result.message);
    assert.equal(submitted.dns.listen, ":53");
    assert.equal(starts, 1, "the fixture covers the real Windows TAP-eligible branch");
    await new Promise((resolve) => childProcess.exec('"remove_tap_device.bat"', {}, resolve));
    effects.invalidateTap();
    assert.equal(await effects.hasTap(), false, "a completed fake removal is a confirmed negative enumeration");
    await new Promise((resolve) => childProcess.exec('"add_tap_device.bat"', {}, resolve));
    effects.invalidateTap();
    assert.equal(await effects.hasTap(), true);
});

test("GUI network isolation retains the real network owners and fakes only OS interfaces and route execution", async () => {
    const net = require("node:net");
    const modulePath = require.resolve("../../main/src/main/features/network/register-network-info-ipc");
    const { NetworkInformation } = require(modulePath);
    const parent = require.cache[modulePath];
    const nativeOs = fixtureLoad.call(Module, "os", parent, false);
    const { NetworkInterfaces } = fixtureLoad.call(Module, "./network-interfaces", parent, false);
    const owner = { mainFrame: {} },
        event = { sender: owner, senderFrame: owner.mainFrame };
    for (const platform of ["win32", "darwin"]) {
        const name = platform === "darwin" ? "en0" : "Fixture Ethernet";
        const service = new NetworkInformation({
            getMainWindow: () => ({ webContents: owner }),
            platform,
            networkInterfaces: () => ({ [name]: Object.values(nativeOs.networkInterfaces())[0] }),
            exec: childProcess.exec,
            isIP: net.isIP,
            isIPv4: net.isIPv4
        });
        assert.equal(service.interfaces instanceof NetworkInterfaces, true);
        assert.deepEqual(service.execute(event, "interfaces"), [{ name, address: "192.0.2.1" }]);
        assert.equal(await service.execute(event, "defaultInterface"), name);
    }
});
