"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { TrafficSession } = require("../../main/src/renderer/features/home/traffic-session");

function fixture() {
    const frames = [],
        scripts = [];
    const view = {
        retryTimer: null,
        intervalID: null,
        client: null,
        trayIconImg: null,
        isWindowShow: true,
        trayDisabled: false,
        resourcesPath: "fixture",
        scriptResult: "",
        settings: { trayScriptPath: "tray.js", trayOrders: [["text"], []] },
        clashWSClient: () => null,
        iconImage: (source) => ({ source }),
        renderTrafficFrame: (frame) => frames.push(frame)
    };
    const owner = new TrafficSession(view, {
        iconPath: (root) => `${root}/icon.png`,
        raw: (client) => client,
        runScript: () => new Promise((resolve) => scripts.push(resolve))
    });
    return { view, owner, frames, scripts };
}

test("traffic retires synchronous termination messages, malformed samples and its owned retry", (t) => {
    const f = fixture();
    t.after(() => f.owner.dispose());
    let receive;
    const client = {
        on(_event, callback) {
            receive = callback;
        },
        terminate() {
            receive('{"up":99,"down":99}');
        }
    };
    f.view.clashWSClient = () => client;
    f.owner.open();
    receive("malformed");
    receive('{"up":"bad","down":1}');
    receive('{"up":1,"down":2}');
    assert.deepEqual(f.frames, [{ up: 1, down: 2 }]);
    f.owner.stop();
    assert.equal(f.view.client, null);
    assert.equal(f.frames.length, 1);
    f.view.clashWSClient = () => null;
    f.owner.open();
    assert.ok(f.view.retryTimer);
    f.owner.dispose();
    assert.equal(f.view.retryTimer, null);
    f.owner.open();
    assert.equal(f.view.retryTimer, null);
});

test("tray script reconfiguration and dashboard disposal retire awaited script output", async (t) => {
    const f = fixture();
    t.after(() => f.owner.dispose());
    f.owner.refreshScript();
    f.owner.refreshScript();
    f.scripts[0]("obsolete");
    await Promise.resolve();
    assert.equal(f.view.scriptResult, "");
    f.scripts[1]("current");
    await Promise.resolve();
    assert.equal(f.view.scriptResult, "current");
    f.owner.refreshScript();
    f.owner.dispose();
    f.scripts[2]("retired");
    await Promise.resolve();
    assert.equal(f.view.scriptResult, "");
    f.owner.refreshScript();
    assert.equal(f.scripts.length, 3);
});

test("tray scripts retain text and text lines while ignoring malformed native replies", async (t) => {
    const f = fixture();
    t.after(() => f.owner.dispose());
    for (const [reply, expected] of [
        [
            ["upload", "download"],
            ["upload", "download"]
        ],
        [
            ["upload", null, "download"],
            ["upload", "download"]
        ],
        [{ unexpected: true }, ""]
    ]) {
        f.owner.refreshScript();
        f.scripts.at(-1)(reply);
        await Promise.resolve();
        assert.deepEqual(f.view.scriptResult, expected);
    }
});
