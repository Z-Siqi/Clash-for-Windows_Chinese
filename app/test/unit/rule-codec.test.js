"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
    RuleCodec,
    addCondition,
    validLogic,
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

test("literal parentheses in a nested regular expression cannot hide a logical rule target", () => {
    for (const kind of ["AND", "OR", "NOT", "SUB-RULE"]) {
        for (const pattern of ["foo\\([)]", "foo[(]\\)"]) {
            const condition = "(DOMAIN-REGEX," + pattern + ")";
            const payload =
                kind === "SUB-RULE"
                    ? condition
                    : kind === "NOT"
                      ? "(" + condition + ")"
                      : "(" + condition + ",(NETWORK,TCP))";
            const rule = kind + "," + payload + ", Route ";
            assert.equal(parseRule(rule).payload, payload);
            assert.equal(parseRule(rule).proxy, "Route");
            assert.equal(validLogic(kind, payload), true);
            assert.equal(
                renameRuleTarget(rule, "Route", "Next"),
                kind === "SUB-RULE" ? rule : rule.replace("Route", "Next")
            );
        }
    }
});

test("rule codec preserves short rules and separate sub-rule namespaces", () => {
    const codec = new RuleCodec();
    assert.equal(codec.serialize({ type: "MATCH", proxy: "DIRECT" }), "MATCH,DIRECT");
    assert.equal(renameRuleTarget("FINAL, Old ,no-resolve", "Old", "New"), "FINAL, New ,no-resolve");
    const subrule = "SUB-RULE,((NETWORK,TCP)),Proxy";
    assert.equal(renameRuleTarget(subrule, "Proxy", "New"), subrule);
    assert.equal(serializeRule(parseRule("FUTURE,anything,Proxy,unknown")), "FUTURE,anything,Proxy,unknown");
});

test("Mihomo regex quantifiers keep their commas and mixed case targets survive edits", () => {
    for (const type of ["DOMAIN-REGEX", "PROCESS-NAME-REGEX", "PROCESS-PATH-REGEX"]) {
        const raw = ` ${type.toLowerCase()} , ^a{1,3}b{2,5}$ , Old `;
        const parsed = parseRule(raw);
        assert.equal(parsed.type, type);
        assert.equal(parsed.payload, "^a{1,3}b{2,5}$");
        assert.equal(parsed.proxy, "Old");
        assert.equal(parsed.params, "");
        assert.equal(serializeRule(parsed), raw);
        assert.equal(renameRuleTarget(raw, "Old", "New"), raw.replace("Old", "New"));
    }
    assert.equal(renameRuleTarget("match,Old", "Old", "New"), "match,New");
    assert.equal(renameRuleTarget("sub-rule,(NETWORK,TCP),Old", "Old", "New"), "sub-rule,(NETWORK,TCP),Old");
});

test("logical condition builder checks the number and nesting of conditions", () => {
    const one = addCondition("AND", "", "DOMAIN-REGEX", "^a{1,3}$");
    const two = addCondition("AND", one, "NETWORK", "TCP");
    assert.equal(two, "((DOMAIN-REGEX,^a{1,3}$),(NETWORK,TCP))");
    assert.equal(validLogic("AND", two), true);
    assert.equal(validLogic("NOT", one), true);
    assert.equal(validLogic("NOT", two), false);
    assert.equal(validLogic("SUB-RULE", `(OR,${two})`), true);
    assert.equal(validLogic("SUB-RULE", "(NETWORK,TCP),(NETWORK,UDP)"), false);
    assert.equal(validLogic("AND", "((NETWORK,TCP)"), false);
    assert.equal(validLogic("OR", "((MATCH,DIRECT))"), false);
    assert.equal(addCondition("OR", one, "NETWORK", "TCP),(NETWORK,UDP"), one);
});

test("Mihomo reads a logical target after all the sibling clauses with or without the outer list", () => {
    for (const kind of ["AND", "OR"]) {
        const payload = "(NETWORK,TCP),(DST-PORT,443)";
        const line = `${kind},${payload}, Route `;
        assert.equal(parseRule(line).payload, payload);
        assert.equal(parseRule(line).proxy, "Route");
        assert.equal(validLogic(kind, payload), true);
        assert.equal(addCondition(kind, payload, "NETWORK", "UDP"), payload + ",(NETWORK,UDP)");
        assert.equal(renameRuleTarget(line, "Route", "Target"), line.replace("Route", "Target"));
        assert.equal(renameRuleTarget(line, "(DST-PORT,443)", "Target"), line);
    }
    assert.equal(validLogic("SUB-RULE", "((NETWORK,TCP))"), false);
    assert.equal(validLogic("AND", "((NOT,(NETWORK,TCP)),(DST-PORT,443))"), false);
    assert.equal(validLogic("OR", "((UNKNOWN,foo),(DOMAIN,fixture.test))"), false);
    assert.equal(validLogic("NOT", "((AND,((NETWORK,TCP),(DST-PORT,443))))"), true);
    assert.equal(validLogic("AND", "((NETWORK,TCP),(UID,1000))", ["AND", "NETWORK"]), false);
});
