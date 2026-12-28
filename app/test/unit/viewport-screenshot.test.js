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

// Keep the real timeout but control how many frames arrive before it. A slow
// host must not accidentally test a stalled first paint instead of a lost ACK.
async function captureWithoutReply(availableFrames, previousStage) {
    const h = browser();
    if (previousStage) h.context.__cfwScreenshotStage = previousStage;
    const deadlines = [];
    let painted = 0;
    let cancelled;
    let published = false;
    Object.assign(h.context, {
        performance: { now: () => painted },
        setTimeout(callback, remaining) {
            deadlines.push(painted + remaining);
            return setTimeout(callback, remaining);
        },
        requestAnimationFrame(callback) {
            if (h.context.__cfwScreenshotStage === "tap-scroll") published = true;
            if (painted < availableFrames) {
                queueMicrotask(() => {
                    painted++;
                    callback();
                });
            }
            return painted + 1;
        },
        cancelAnimationFrame(frame) {
            cancelled = frame;
        }
    });
    await assert.rejects(
        h.capture("tap-scroll", () => true, { enabled: true, timeoutMs: 30 }),
        /timed out/
    );
    assert.equal(painted, availableFrames);
    assert.equal(cancelled, availableFrames + 1);
    assert.deepEqual(deadlines, Array(availableFrames + 1).fill(30));
    return { published, stage: h.context.__cfwScreenshotStage };
}

test("missing capture acknowledgement is bounded and releases the stage", async () => {
    const { published, stage } = await captureWithoutReply(2);
    assert.equal(published, true);
    assert.equal(stage, "");
});

test("a stalled first or second paint never owns a screenshot stage", async () => {
    assert.deepEqual(await captureWithoutReply(0), { published: false, stage: undefined });
    assert.deepEqual(await captureWithoutReply(1, "previous"), { published: false, stage: "previous" });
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
