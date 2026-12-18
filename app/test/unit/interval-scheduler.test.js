"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createIntervalScheduler } = require("../../main/src/shared/core/runtime/interval-scheduler");

test("default timers preserve a browser receiver, actually fire and retire their interval", async () => {
    const vm = require("node:vm");
    const fs = require("node:fs");
    const { browserTimerContext } = require("../fixtures/browser-timer-context");
    const context = browserTimerContext();
    vm.runInContext(
        fs.readFileSync(require.resolve("../../main/src/shared/core/runtime/interval-scheduler"), "utf8"),
        context
    );
    const scheduler = context.module.exports.createIntervalScheduler({
        isActive: () => true,
        createId: () => "browser"
    });
    let fired = 0;
    let ready;
    const firstTick = new Promise((resolve) => {
        ready = resolve;
    });
    let deadline;
    const id = scheduler.add(() => {
        fired++;
        ready();
    }, 5);
    try {
        await Promise.race([
            firstTick,
            new Promise((_, reject) => {
                deadline = setTimeout(() => reject(Error("Browser interval did not fire")), 1000);
            })
        ]);
        assert.ok(fired > 0);
        scheduler.stop(id);
        const retired = fired;
        await new Promise((resolve) => setTimeout(resolve, 20));
        assert.equal(fired, retired);
        assert.deepEqual(Array.from(context.timerCalls), ["setInterval", "clearInterval"]);
    } finally {
        clearTimeout(deadline);
        scheduler.dispose();
    }
});

test("interval scheduler pauses, resumes and permanently stops tasks", () => {
    let active = true,
        nextId = 0;
    const started = [],
        cleared = [];
    const scheduler = createIntervalScheduler({
        isActive: () => active,
        createId: () => `task-${++nextId}`,
        setIntervalFn: (callback, interval) => {
            const handle = { callback, interval, id: started.length + 1 };
            started.push(handle);
            return handle;
        },
        clearIntervalFn: (handle) => cleared.push(handle)
    });
    const first = scheduler.add(() => {}, 1000);
    assert.equal(started.length, 1);
    scheduler.pause(first);
    assert.equal(scheduler.getAll()[0].intervalId, -1);
    scheduler.resume(first);
    assert.equal(started.length, 2);
    scheduler.pause(first);
    scheduler.stop(first);
    assert.equal(scheduler.getAll().length, 0, "stopping a paused page task must prevent later resume");
    active = false;
    const second = scheduler.add(() => {}, 2000);
    assert.equal(scheduler.getAll()[0].intervalId, -1);
    scheduler.resumeAll();
    assert.equal(started.length, 3);
    scheduler.stopAll();
    assert.equal(scheduler.getAll().length, 0);
    assert.equal(second, "task-2");
    assert.equal(cleared.length, 3);
});

test("scheduler coalesces slow tasks and retires timer callbacks queued before pause or disposal", async () => {
    let id = 0,
        calls = 0,
        release;
    const timers = [],
        errors = [];
    const gate = new Promise((resolve) => {
        release = resolve;
    });
    const scheduler = createIntervalScheduler({
        isActive: () => true,
        createId: () => String(++id),
        setIntervalFn: (callback) => {
            const timer = { callback };
            timers.push(timer);
            return timer;
        },
        clearIntervalFn() {},
        onError: (error) => errors.push(error)
    });
    const task = scheduler.add(async () => {
        calls++;
        if (calls === 1) await gate;
    }, 10);
    timers[0].callback();
    timers[0].callback();
    await Promise.resolve();
    assert.equal(calls, 1);
    scheduler.pause(task);
    scheduler.resume(task);
    timers[0].callback();
    timers[1].callback();
    assert.equal(calls, 1, "a resumed timer must not overlap the earlier unresolved task");
    release();
    await new Promise((resolve) => setImmediate(resolve));
    timers[1].callback();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 2);
    timers[1].callback();
    scheduler.dispose();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(calls, 2, "disposal retires an already queued microtask");
    assert.equal(scheduler.getAll().length, 0);
    assert.equal(errors.length, 0);
    assert.throws(() => scheduler.add(() => {}, 10), /disposed/);
});
