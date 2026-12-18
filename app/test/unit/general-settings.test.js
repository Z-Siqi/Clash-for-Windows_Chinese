"use strict";

const assert = require("node:assert/strict");
const { test } = require("node:test");
const { createGeneralPageWorkflow } = require("../../main/src/renderer/features/clash-core/general-page-workflow");
const path = require("node:path");

const root = path.resolve(__dirname, "../../..");
const electronRoot = path.join(root, "app/main/src");
const { parsePort, buildDashboardUrl } = require(
    path.join(electronRoot, "renderer/features/clash-core/general-settings")
);

assert.equal(parsePort("1"), 1);
assert.equal(parsePort(" 65535 "), 65535);
for (const invalid of ["", "0", "65536", "65353.5", "1e3", "text", null]) {
    assert.equal(parsePort(invalid), null, `accepted invalid port ${String(invalid)}`);
}

const dashboard = new URL(
    buildDashboardUrl({
        controllerPort: 9090,
        secret: "token + / 中文"
    })
);
assert.equal(dashboard.protocol, "https:");
assert.equal(
    require(path.join(electronRoot, "shared/core/network/external-url-policy")).normalizeExternalUrl(dashboard.href, {
        allowLoopbackHttp: true
    }),
    dashboard.href
);
assert.equal(dashboard.hostname, "yacd.haishan.me");
assert.equal(dashboard.searchParams.get("hostname"), "127.0.0.1");
assert.equal(dashboard.searchParams.get("port"), "9090");
assert.equal(dashboard.searchParams.get("secret"), "token + / 中文");
assert.throws(() => buildDashboardUrl({ controllerPort: 0 }), RangeError);

console.log("general settings smoke: PASS");

test("manual port waits for fixed intent persistence and restores saved data on rejection", async () => {
    let actualPort = 7890,
        savedPort = 7890,
        rejectSave = false,
        entered,
        release;
    const begun = new Promise((resolve) => {
            entered = resolve;
        }),
        gate = new Promise((resolve) => {
            release = resolve;
        });
    const labels = new Proxy({}, { get: (_target, key) => () => String(key) });
    const owner = createGeneralPageWorkflow({
        getLanguage: () => labels,
        path,
        checkMixedPort: async () => true,
        schedule: (callback) => callback(),
        utilities: {
            updateYaml: async (_file, _key, value) => {
                savedPort = value;
            }
        }
    });
    const publications = [],
        alerts = [];
    const page = {
        clashPath: "isolated-home",
        port: 7890,
        confData: { "mixed-port": 7890 },
        settings: { randomMixedPort: true },
        homeOperations: { runProxyOperation: async (_name, action) => action() },
        clashApi: {
            getConfig: async () => ({ status: 200, data: { "mixed-port": actualPort } }),
            patchConfig: async (value) => {
                actualPort = value["mixed-port"];
                return { status: 204 };
            }
        },
        $input: async () => ({ port: "7891" }),
        async patchSettings({ obj }) {
            entered();
            await gate;
            if (rejectSave) throw Error("synthetic denied write");
            Object.assign(this.settings, obj);
        },
        setConfData({ data }) {
            this.confData = data;
            publications.push(data);
        },
        setupComponent() {},
        $alert: async (value) => alerts.push(value)
    };
    const changing = owner.methods.handleEditMixedPort.call(page);
    await begun;
    assert.equal(page.settings.randomMixedPort, true);
    assert.equal(page.port, 7890);
    assert.deepEqual(publications, []);
    release();
    assert.equal(await changing, true);
    assert.equal(page.settings.randomMixedPort, false);
    assert.equal(page.port, 7891);
    assert.equal(savedPort, 7891);
    rejectSave = true;
    page.$input = async () => ({ port: "7892" });
    assert.equal(await owner.methods.handleEditMixedPort.call(page), false);
    assert.equal(actualPort, 7891);
    assert.equal(savedPort, 7891);
    assert.equal(page.port, 7891);
    assert.equal(page.confData["mixed-port"], 7891);
    assert.equal(publications.length, 1);
    assert.equal(alerts[0].content, "mixedPortSaveFailed");
});
