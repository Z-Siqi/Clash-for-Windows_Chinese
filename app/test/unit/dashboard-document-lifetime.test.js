"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { DashboardDocumentLifetime } = require("../../main/src/main/core/native/dashboard-document-lifetime");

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
