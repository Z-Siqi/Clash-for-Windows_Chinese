"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { HomePublicContentController } = require("../../main/src/renderer/features/home/public-content-controller");
const { MacDnsClient } = require("../../main/src/renderer/features/home/mac-dns-client");

function fixture() {
    const state = { silentUpgrade: false, portable: false, adsEnabled: true };
    const updates = [],
        ads = [];
    const dependencies = {
        state: { read: () => state, update: (notice) => updates.push(notice), ads: (value) => ads.push(value) },
        remote: {
            getVersion: async () => "0.20.0",
            getUpdate: async () => ({ status: 200, data: { tag_name: "0.20.1", assets: [] } }),
            getAds: async () => ({ status: 200, data: { feedback: ["fixture"] } }),
            open() {}
        },
        target: { platform: "linux", arch: "x64" }
    };
    return { owner: new HomePublicContentController(dependencies), dependencies, state, updates, ads };
}

test("concurrent background checks share one request and publish the validated release route", async () => {
    const item = fixture();
    const first = item.owner.check(),
        second = item.owner.check();
    assert.equal(first, second);
    assert.equal(await first, true);
    assert.equal(item.updates.length, 1);
    assert.equal(item.updates[0].version, "0.20.1");
    assert.match(item.updates[0].releasePage, /\/releases\/tag\/0\.20\.1$/);
});

test("public content cannot publish after teardown or after ads are disabled", async () => {
    for (const operation of ["check", "ads"]) {
        const item = fixture();
        let finish;
        const pending = new Promise((resolve) => {
            finish = resolve;
        });
        if (operation === "check") item.dependencies.remote.getUpdate = () => pending;
        else item.dependencies.remote.getAds = () => pending;
        const running = item.owner[operation]();
        await Promise.resolve();
        item.owner.dispose();
        finish({ status: 200, data: { tag_name: "0.20.1", feedback: ["late"] } });
        await running;
        assert.deepEqual(item.updates, []);
        assert.deepEqual(item.ads, []);
    }
    const item = fixture();
    item.state.adsEnabled = false;
    item.dependencies.remote.getAds = async () => assert.fail("disabled content cannot fetch");
    await item.owner.ads();
});

test("macOS DNS adapter accepts only parsed IP addresses and preserves reset arguments", async () => {
    const calls = [];
    const client = new MacDnsClient({
        runMacCommand: async (args) => {
            calls.push(args);
            return { success: true, output: "dns=127.0.0.1,invalid,::1;" };
        },
        net: require("node:net")
    });
    assert.deepEqual(await client.get(), ["127.0.0.1", "::1"]);
    assert.equal(await client.set([]), true);
    assert.equal(await client.set(["127.0.0.1"]), true);
    assert.deepEqual(calls, [
        ["-dns", "query"],
        ["-dns", "reset"],
        ["-dns", "127.0.0.1"]
    ]);
});
