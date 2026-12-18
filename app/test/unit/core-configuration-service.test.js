"use strict";
const test = require("node:test"),
    assert = require("node:assert/strict"),
    { EventEmitter } = require("node:events");
const { CoreConfigurationService } = require("../../main/src/main/features/clash-core/core-configuration-service");
function fixture(overrides = {}) {
    const updates = [],
        messages = [];
    const owner = Object.assign(new EventEmitter(), {
        mainFrame: {},
        isDestroyed: () => false,
        send: (...args) => messages.push(args)
    });
    const service = new CoreConfigurationService({
        getMainWindow: () => ({ webContents: owner }),
        directories: { home: async () => "/home", localFile: async () => {} },
        createConfig: () => ({ updateValueAsync: async (...args) => updates.push(args) }),
        platform: "linux",
        ...overrides
    });
    return { service, owner, event: { sender: owner, senderFrame: owner.mainFrame }, updates, messages };
}
test("configuration authorization survives routes but a replacing document cannot complete delayed authorization", async () => {
    let complete;
    const gate = new Promise((resolve) => {
        complete = resolve;
    });
    const f = fixture({ directories: { home: () => gate, localFile: async () => {} } });
    const editing = f.service.execute(f.event, "update-value", { home: "/home", key: "mixed-port", value: "7896" });
    f.owner.emit("did-start-navigation", {}, "file:///dashboard#/settings", true, true);
    complete("/home");
    await editing;
    assert.deepEqual(f.updates, [["/home", "mixed-port", 7896]]);
    const obsolete = f.service.execute(f.event, "update-value", { home: "/home", key: "mixed-port", value: 7897 });
    f.owner.emit("did-start-navigation", {}, "file:///dashboard", false, true);
    await assert.rejects(obsolete, /document was replaced/);
    assert.equal(f.updates.length, 1);
});
test("GeoIP updates hold one home reservation and progress never reaches a replacing dashboard document", async () => {
    let complete, entered, progress;
    const gate = new Promise((resolve) => {
            complete = resolve;
        }),
        started = new Promise((resolve) => {
            entered = resolve;
        });
    const f = fixture({
        geoipRuntime: {
            update: async ({ onProgress }) => {
                progress = onProgress;
                entered();
                return gate;
            }
        }
    });
    const updating = f.service.execute(f.event, "update-geoip", {
        home: "/home",
        id: 1,
        url: "https://fixture.invalid",
        token: ""
    });
    await started;
    await assert.rejects(f.service.execute(f.event, "update-geoip", { home: "/home", id: 2 }), /unavailable/);
    f.owner.emit("did-start-navigation", {}, "file:///dashboard#/settings", true, true);
    progress(0.5);
    assert.deepEqual(f.messages, [["geoip-progress", { id: 1, percent: 0.5 }]]);
    f.owner.emit("did-start-navigation", {}, "file:///dashboard", false, true);
    progress(1);
    complete(123);
    assert.equal(await updating, 123);
    assert.equal(f.messages.length, 1);
    assert.equal(await f.service.execute(f.event, "update-geoip", { home: "/home", id: 3 }), 123);
});
