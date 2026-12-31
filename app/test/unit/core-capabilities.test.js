"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const {
    builtinProxyTargets,
    builtinGroupMembers,
    reservedProxyName,
    proxyTypes,
    ruleTypes,
    supportsScriptMode,
    isRoutingModeSupported,
    normalizeRoutingMode
} = require("../../main/src/shared/core/clash-core/core-capabilities");

test("routing modes reflect the selected core's actual API capability", () => {
    assert.equal(supportsScriptMode("clash"), true);
    assert.equal(supportsScriptMode("mihomo"), false);
    assert.equal(isRoutingModeSupported("clash", "script"), true);
    assert.equal(isRoutingModeSupported("mihomo", "script"), false);
    assert.equal(isRoutingModeSupported("mihomo", "rule"), true);
    assert.equal(normalizeRoutingMode("mihomo", "script"), "rule");
    assert.equal(normalizeRoutingMode("mihomo", "direct"), "direct");
});

test("the core distinguishes built-in rule targets, group members and custom GLOBAL", () => {
    assert.ok(builtinProxyTargets("mihomo").includes("PASS-RULE"));
    assert.ok(builtinGroupMembers("mihomo").includes("PASS-RULE"));
    assert.deepEqual(builtinGroupMembers("clash"), ["DIRECT", "REJECT"]);
    for (const core of ["mihomo", "clash"]) {
        assert.equal(builtinGroupMembers(core).includes("GLOBAL"), false);
        assert.equal(reservedProxyName(core, "GLOBAL", false), true);
        assert.ok(proxyTypes(core).includes("vless"));
        assert.ok(proxyTypes(core).includes("wireguard"));
        assert.ok(ruleTypes(core).includes("IP-CIDR6"));
    }
    assert.equal(reservedProxyName("mihomo", "PASS-RULE", true), true);
    assert.equal(reservedProxyName("mihomo", "GLOBAL", true), false);
    assert.equal(reservedProxyName("clash", "GLOBAL", true), true);
    assert.ok(!ruleTypes("mihomo", "win32").includes("UID"));
    assert.ok(ruleTypes("mihomo", "linux").includes("UID"));
    assert.equal(new Set(ruleTypes("mihomo", "linux")).size, 37);
    assert.equal(new Set(proxyTypes("mihomo")).size, 28);
});
