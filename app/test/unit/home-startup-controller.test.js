"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { HomeStartupController } = require("../../main/src/renderer/features/home/startup-controller");
const { createStartupCoordinator } = require("../../main/src/renderer/features/home/startup-coordinator");

function fixture(blocked) {
    const calls = [];
    let finish,
        initializing = true;
    const step = (name) => async () => {
        calls.push(name);
        if (blocked === name)
            await new Promise((resolve) => {
                finish = resolve;
            });
        return true;
    };
    const owner = new HomeStartupController({
        state: { stopping: () => false, initializing: () => initializing },
        environment: { prepareDesktop: step("desktop"), prepareConfiguration: step("configuration") },
        desktop: { bind: () => calls.push("bind"), shortcuts: () => calls.push("shortcuts") },
        core: {
            poll: () => calls.push("poll"),
            publishController: step("controller"),
            start: step("start"),
            ready: step("ready"),
            connected: () => calls.push("connected"),
            failed: () => calls.push("failed")
        },
        profiles: {
            recover: step("recover"),
            detectInterface: step("interface"),
            ssid: step("ssid"),
            apply: step("apply"),
            finish: async () => {
                calls.push("finish");
                initializing = false;
            }
        },
        background: {
            announce: () => calls.push("announce"),
            start: () => calls.push("background")
        }
    });
    return { owner, calls, finish: () => finish() };
}

test("one startup run owns base readiness, recovery, saved-profile apply and background work in order", async () => {
    const item = fixture();
    const first = item.owner.run();
    assert.equal(item.owner.run(), first);
    await first;
    assert.deepEqual(item.calls, [
        "desktop",
        "bind",
        "configuration",
        "poll",
        "controller",
        "start",
        "ready",
        "connected",
        "recover",
        "announce",
        "interface",
        "ssid",
        "apply",
        "finish",
        "background",
        "shortcuts"
    ]);
});

test("teardown retires every awaited startup continuation without finalizing or starting later steps", async () => {
    for (const blocked of [
        "desktop",
        "configuration",
        "controller",
        "start",
        "ready",
        "recover",
        "interface",
        "ssid",
        "apply"
    ]) {
        const item = fixture(blocked);
        const operation = item.owner.run();
        while (!item.calls.includes(blocked)) await Promise.resolve();
        const before = [...item.calls];
        item.owner.dispose();
        item.finish();
        await operation;
        assert.deepEqual(item.calls, before, blocked);
    }
});

test("disposing startup coordination releases deferred callers and prevents a late second apply", async () => {
    const coordinator = createStartupCoordinator();
    let finish,
        calls = 0;
    const home = {
        isInitializing: true,
        refreshProfile: async () => {
            calls++;
            await new Promise((resolve) => {
                finish = resolve;
            });
            return { success: true };
        }
    };
    const deferred = coordinator.result(home);
    const applying = coordinator.apply(home);
    await coordinator.prepare(home, () => {});
    coordinator.dispose(home);
    assert.deepEqual(await deferred, { success: false, message: null });
    finish();
    await applying;
    assert.equal(calls, 1);
    await coordinator.prepare(home, () => assert.fail("retired preparation"));
});

test("desktop announcement uses the active catalog once on every Windows release", () => {
    const { createHomeStartup } = require("../../main/src/renderer/features/home/startup-adapter");
    const messages = [];
    const startup = createHomeStartup(
        { showStartup: false },
        {
            cache: { put() {} },
            keys: {},
            environment: { runtimeInfo: { release: "6.3" } },
            isWindows: () => true,
            notify: (...args) => messages.push(args),
            getLanguage: () => ({ cfwRunInBg: () => "后台运行", enjoyFreedom: () => "本地化提示" })
        }
    );
    startup.dependencies.background.announce();
    startup.dependencies.background.announce();
    assert.deepEqual(messages, [["后台运行", "本地化提示"]]);
});
