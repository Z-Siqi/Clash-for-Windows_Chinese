"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const vm = require("node:vm");
const { captureViewportStage } = require("../fixtures/electron-security-smoke/viewport-screenshot");

function browser() {
    let frames = 0;
    const context = vm.createContext({
        setTimeout,
        clearTimeout,
        performance,
        requestAnimationFrame: (callback) =>
            setTimeout(() => {
                frames++;
                callback();
            }, 1),
        cancelAnimationFrame: clearTimeout
    });
    const capture = vm.runInContext(`(${captureViewportStage.toString()})`, context);
    return { context, capture, frames: () => frames };
}

test("serialized viewport capture waits for paint, scroll readiness and actual capture acknowledgement", async () => {
    const h = browser();
    let finished = false;
    const capture = h
        .capture("tap-scroll", () => h.frames() >= 4, { enabled: true })
        .then(() => {
            finished = true;
        });
    assert.equal(h.context.__cfwScreenshotStage, undefined);
    while (h.context.__cfwScreenshotStage !== "tap-scroll") await new Promise((resolve) => setTimeout(resolve, 1));
    assert.ok(h.frames() >= 4);
    await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(finished, false, "a slow compositor cannot let the caller collapse the disclosure");
    assert.equal(h.context.__cfwScreenshotStage, "tap-scroll");
    h.context.__cfwScreenshotCaptured = "tap-scroll";
    await capture;
    assert.equal(h.context.__cfwScreenshotStage, "");
});

test("a disclosure changing before capture fails instead of accepting a collapsed viewport", async () => {
    const h = browser();
    let open = true;
    const capture = h.capture("tap-scroll", () => open, { enabled: true });
    while (h.context.__cfwScreenshotStage !== "tap-scroll") await new Promise((resolve) => setTimeout(resolve, 1));
    open = false;
    await assert.rejects(capture, /Viewport changed/);
    assert.equal(h.context.__cfwScreenshotStage, "");
});

test("missing capture acknowledgement is bounded and releases the stage", async () => {
    const h = browser();
    await assert.rejects(
        h.capture("tap-scroll", () => true, { enabled: true, timeoutMs: 30 }),
        /timed out/
    );
    assert.equal(h.context.__cfwScreenshotStage, "");
});

test("non-capture probes still verify paint and viewport readiness without waiting for a missing collector", async () => {
    const h = browser();
    await h.capture("tap-scroll", () => true);
    assert.ok(h.frames() >= 2);
    assert.equal(h.context.__cfwScreenshotStage, undefined);
});

test("a late replacement-list capture cannot acknowledge the following TUN preview", async () => {
    const h = browser();
    const stage = async (name) => {
        while (h.context.__cfwScreenshotStage !== name) await new Promise((resolve) => setTimeout(resolve, 1));
    };
    const previous = h.capture("replacement-list", () => true, { enabled: true });
    await stage("replacement-list");
    await new Promise((resolve) => setTimeout(resolve, 225));
    assert.equal(h.context.__cfwScreenshotStage, "replacement-list");
    h.context.__cfwScreenshotCaptured = "replacement-list";
    await previous;
    const current = h.capture("tun-preview", () => true, { enabled: true });
    await stage("tun-preview");
    h.context.__cfwScreenshotCaptured = "replacement-list";
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(h.context.__cfwScreenshotStage, "tun-preview");
    h.context.__cfwScreenshotCaptured = "tun-preview";
    await current;
    assert.equal(h.context.__cfwScreenshotStage, "");
});
