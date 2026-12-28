"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { applicationStartup } = require("../fixtures/application-startup");
const turn = () => new Promise(setImmediate);

test("real startup shares delayed initialization and registers application features once across dashboard recreation", async () => {
    const fixture = applicationStartup();
    const started = fixture.start();
    assert.deepEqual(fixture.calls, ["disable-acceleration", "protocol"]);
    fixture.app.emit("ready");
    fixture.app.emit("activate");
    fixture.app.emit("ready");
    assert.equal(fixture.windows.length, 0);
    fixture.shell.resolve();
    await started;
    await turn();
    assert.equal(fixture.calls.filter((call) => call === "bounds-load").length, 1);
    fixture.app.emit("activate");
    fixture.app.emit("activate");
    assert.equal(fixture.windows.length, 0);
    fixture.bounds.resolve();
    await turn();
    assert.equal(fixture.windows.length, 1);
    assert.equal(fixture.calls.filter((call) => call === "show").length, 1);
    fixture.windows[0].close();
    fixture.app.emit("activate");
    fixture.app.emit("activate");
    await turn();
    assert.equal(fixture.windows.length, 2);
    for (const name of [
        "bounds-load",
        "shutdown-handler",
        "download",
        "capabilities",
        "power",
        "window-ipc",
        "tray-ipc",
        "notification",
        "tray-state",
        "tray",
        "speed",
        "menu"
    ])
        assert.equal(fixture.calls.filter((call) => call === name).length, 1, name);
    assert.equal(fixture.calls.filter((call) => call === "window-lifecycle").length, 2);
    assert.equal(fixture.calls.filter((call) => call === "bounds-attach").length, 2);
    fixture.app.quit();
    fixture.app.emit("activate");
    await turn();
    assert.equal(fixture.windows.length, 2);
    assert.equal(
        fixture.calls.some((call) => Array.isArray(call) && call[0] === "error"),
        false
    );
});

for (const phase of ["shell", "bounds"]) {
    test(`quit during ${phase} initialization prevents a late dashboard`, async () => {
        const fixture = applicationStartup();
        const started = fixture.start();
        fixture.app.emit("ready");
        if (phase === "bounds") {
            fixture.shell.resolve();
            await started;
            await turn();
            assert.ok(fixture.calls.includes("bounds-load"));
        }
        fixture.app.quit();
        fixture.shell.resolve();
        fixture.bounds.resolve();
        await started;
        fixture.app.emit("activate");
        await turn();
        assert.equal(fixture.windows.length, 0);
        assert.equal(fixture.calls.includes("capabilities"), false);
    });
}

test("a failed dashboard creation settles through the application error handler", async (t) => {
    const errors = [];
    const { applicationConsole } = require("../../main/src/main/core/native/application-console");
    t.mock.method(console, "error", () => assert.fail("Unexpected direct console write"));
    t.mock.method(applicationConsole, "error", (...args) => errors.push(args));
    const fixture = applicationStartup({ failWindow: true });
    const started = fixture.start();
    fixture.app.emit("ready");
    fixture.shell.resolve();
    fixture.bounds.resolve();
    await started;
    await turn();
    fixture.app.emit("activate");
    await turn();
    assert.equal(fixture.windows.length, 0);
    assert.equal(fixture.calls.filter((call) => call === "quit").length, 1);
    assert.equal(errors.length, 1);
    assert.equal(fixture.calls.includes("capabilities"), false);
});

test("a secondary instance never registers a protocol or starts initialization", async () => {
    const fixture = applicationStartup({ lock: false });
    await fixture.start();
    fixture.app.emit("ready");
    fixture.app.emit("activate");
    await turn();
    assert.equal(fixture.calls.includes("protocol"), false);
    assert.equal(fixture.calls.includes("bounds-load"), false);
    assert.equal(fixture.windows.length, 0);
});
