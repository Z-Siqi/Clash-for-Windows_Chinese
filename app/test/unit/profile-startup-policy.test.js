"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const yaml = require("../../main/node_modules/yaml");
const { SsidStrategyPolicy } = require("../../main/src/renderer/features/home/ssid-strategy-policy");
const { ProfileStartup } = require("../../main/src/renderer/features/home/profile-startup");
const { homePage } = require("../fixtures/home-page");

test("missing or empty SSID strategies restore saved defaults instead of parsing undefined", async () => {
    for (const source of [undefined, null, "", "  ", "{}", "strategy: null", "strategy: []"]) {
        const effects = [],
            errors = [];
        const page = homePage({
            yaml,
            getWlanInterfaces: async () => [{ SSID: "local" }],
            cache: { get: () => false },
            logger: { error: (value) => errors.push(value) }
        });
        const vm = {
            settings: { ssidStrategyText: source },
            confData: {},
            setMatchedSSID: (value) => effects.push(value),
            changeIsMixinEnable: (value) => effects.push(value),
            chagneIsTunEnable: (value) => effects.push(value),
            $setSystemProxy: async (value) => {
                effects.push(value);
                return true;
            },
            setIsSystemProxyOn: (value) => effects.push(value)
        };
        await page.methods.setSSIDOptions.call(vm);
        assert.equal(errors.length, 0);
        assert.equal(effects.length, 5);
    }
    const policy = new SsidStrategyPolicy({ yaml });
    assert.deepEqual(policy.parse("strategy:\n  local: {tun: false}"), { local: { tun: false } });
    assert.throws(() => policy.parse("[broken"));
});

test("profile preparation publishes recovery only after persistence and loading, and a retry clears failure", async () => {
    const events = [];
    let fail = true;
    const startup = new ProfileStartup({
        async initialize() {
            events.push("initialize");
            if (fail) throw Object.assign(Error("private source"), { code: "EACCES" });
            return { recovery: { source: "local", requiresReview: true } };
        },
        load() {
            events.push("load");
        },
        publishRecovery: (value) => events.push(value)
    });
    assert.equal(await startup.prepare(), false);
    assert.deepEqual(events, ["initialize", { code: "CFW_PROFILES_UNAVAILABLE", unavailable: true }]);
    fail = false;
    events.length = 0;
    assert.equal(await startup.prepare(), true);
    assert.deepEqual(events, [
        "initialize",
        "load",
        { code: "CFW_PROFILES_RECOVERED", source: "local", requiresReview: true }
    ]);
});
