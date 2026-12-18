"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
    RuleCodec,
    parseRule,
    serializeRule,
    renameRuleTarget
} = require("../../main/src/renderer/features/profiles/rule-syntax");

test("logical rules preserve nested expressions and escaped delimiters", () => {
    const raw = String.raw`AND,((DOMAIN,example.com),(DOMAIN-REGEX,foo\,bar\)baz)), Proxy ,no-resolve`;
    const parsed = parseRule(raw);
    assert.equal(parsed.type, "AND");
    assert.equal(parsed.proxy, "Proxy");
    assert.equal(parsed.params, ",no-resolve");
    assert.equal(serializeRule(parsed), raw);
    assert.equal(renameRuleTarget(raw, "Proxy", "New"), raw.replace(" Proxy ", " New "));
});

test("rule codec preserves short rules and separate sub-rule namespaces", () => {
    const codec = new RuleCodec();
    assert.equal(codec.serialize({ type: "MATCH", proxy: "DIRECT" }), "MATCH,DIRECT");
    assert.equal(renameRuleTarget("FINAL, Old ,no-resolve", "Old", "New"), "FINAL, New ,no-resolve");
    const subrule = "SUB-RULE,((NETWORK,TCP)),Proxy";
    assert.equal(renameRuleTarget(subrule, "Proxy", "New"), subrule);
    assert.equal(serializeRule(parseRule("FUTURE,anything,Proxy,unknown")), "FUTURE,anything,Proxy,unknown");
});
