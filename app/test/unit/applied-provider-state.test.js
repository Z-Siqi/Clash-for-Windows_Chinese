"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { AppliedProviderState } = require("../../main/src/main/features/providers/applied-provider-state");

test("provider state replaces accepted definitions and clears them for invalid configurations", () => {
    const state = new AppliedProviderState(JSON.parse);
    state.publish('{"proxy-providers":{"example":{"path":"example.yaml"}}}');
    assert.deepEqual(state.get(), { "proxy-providers": { example: { path: "example.yaml" } }, "rule-providers": {} });
    state.publish("[broken");
    assert.deepEqual(state.get(), {});
    state.publish("null");
    assert.deepEqual(state.get(), {});
    state.publish('{"rule-providers":{"rules":{}}}');
    assert.deepEqual(state.get(), { "proxy-providers": {}, "rule-providers": { rules: {} } });
});
