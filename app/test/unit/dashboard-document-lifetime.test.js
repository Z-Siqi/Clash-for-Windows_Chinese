"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { DashboardDocumentLifetime } = require("../../main/src/main/core/native/dashboard-document-lifetime");
const { observeNavigationEvents } = require("../fixtures/electron-security-smoke/navigation-events");

test("the dashboard smoke rejects missing or contradictory navigation flags even after later good events", () => {
    const document = { isSameDocument: false, isMainFrame: true };
    const route = { isSameDocument: true, isMainFrame: true };
    const frame = { isSameDocument: false, isMainFrame: false };
    for (const event of [
        [frame, false, false],
        [frame, false, true],
        [document, true, true],
        [route, false, true],
        [document],
        [{}, false, true]
    ]) {
        const owner = new EventEmitter();
        const verified = observeNavigationEvents(owner);
        assert.equal(verified(), false);
        const [details, ...flags] = event;
        owner.emit("did-start-navigation", details, "file:///fixture", ...flags);
        owner.emit("did-start-navigation", document, "file:///fixture", false, true);
        assert.equal(verified(), false, "a full navigation alone is insufficient");
        owner.emit("did-start-navigation", route, "file:///fixture#/profiles", true, true);
        assert.equal(verified(), details === frame && flags[1] === false);
    }
});

test("dashboard document lifetime preserves in-page routes and subframes while revoking replacement, crash and destruction", () => {
    const owner = new EventEmitter();
    let retired = 0;
    const lifetime = new DashboardDocumentLifetime(owner, () => retired++);
    owner.emit("did-start-loading");
    owner.emit("did-start-navigation", {}, "file:///fixture#/connections", true, true);
    owner.emit("did-start-navigation", {}, "https://fixture.invalid/", false, false);
    assert.equal(retired, 0);
    owner.emit("did-start-navigation", {}, "file:///fixture", false, true);
    assert.equal(retired, 1);
    owner.emit("render-process-gone");
    assert.equal(retired, 2);
    owner.emit("destroyed");
    assert.equal(retired, 3);
    assert.equal(owner.listenerCount("did-start-navigation"), 0);
    assert.equal(owner.listenerCount("render-process-gone"), 0);
    assert.equal(owner.listenerCount("destroyed"), 0);
    lifetime.dispose();
    owner.emit("did-start-navigation", {}, "file:///fixture", false, true);
    assert.equal(retired, 3);
});
