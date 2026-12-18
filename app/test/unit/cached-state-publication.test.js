"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const {
    CachedStatePublication
} = require("../../main/src/renderer/features/application-state/cached-state-publication");
const { createAppMutations } = require("../../main/src/renderer/features/application-state/mutations");
const { preferenceKeys } = require("../../main/src/renderer/features/settings/preference-keys");

const examples = [
    ["SET_LOG_FILE_PATH", "logFilePath", "LAST_LOG_FILE_PATH", { path: "logs/../current.log" }, "current.log"],
    [
        "SET_DETECTED_INTERFACE_NAME",
        "detectedInterfaceName",
        "DETECTED_INTERFACE_NAME",
        { interfaceName: "test0" },
        "test0"
    ],
    ["SET_CURRENT_ROUTE_PATH", "currentRoutePath", "CURRENT_ROUTE_PATH", { path: "/home/server" }, "/home/server"],
    [
        "SET_ROUTER_HIJACK_MAC_ADDRESSES",
        "routerHijackMacAddresses",
        "ROUTER_HIJACK_MAC_ADDRESSES",
        { addresses: ["test"] },
        ["test"]
    ],
    [
        "SET_ROUTER_HIJACK_IDENTITY_TOKENS",
        "routerHijackIdentityTokens",
        "ROUTER_HIJACK_IDENTITY_TOKENS",
        { tokens: ["token"] },
        ["token"]
    ],
    ["SET_TUN_SETTINGS", "tunSettings", "TUN_SETTINGS", { settings: { enable: true } }, { enable: true }],
    ["SET_IS_SYSTEM_PROXY_ON", "isSystemProxyOn", "SYSTEM_PROXY", { isOn: true }, true],
    ["CHANGE_IS_TUN_ENABLE", "isTunEnable", "IS_TUN", { isTun: true }, true, "isTun"],
    ["CHANGE_IS_MIXIN_ENABLE", "isMixinEnable", "IS_MIXIN", { isMixin: true }, true, "isMixin"]
];

function owner(cache, mirrors = {}) {
    return new CachedStatePublication({
        persistence: { cache, keys: preferenceKeys },
        mirrors,
        transitions: createAppMutations({ path: path.posix, connectionStatus: {} })
    }).bindings();
}

test("all cached transitions persist the normalized draft before publishing state or startup mirrors", () => {
    for (const [name, field, key, payload, expected, mirror] of examples) {
        const state = { matchedSSID: "", [field]: "previous", unrelated: { retained: true } };
        const mirrors = { isTun: "previous", isMixin: "previous" };
        let writes = 0;
        const mutations = owner(
            {
                put(savedKey, value) {
                    writes++;
                    assert.equal(savedKey, preferenceKeys[key]);
                    assert.deepEqual(value, expected);
                    assert.equal(state[field], "previous");
                    if (mirror) assert.equal(mirrors[mirror], "previous");
                }
            },
            mirrors
        );
        mutations[name](state, payload);
        assert.equal(writes, 1);
        assert.deepEqual(state[field], expected);
        if (mirror) assert.deepEqual(mirrors[mirror], expected);
        assert.deepEqual(state.unrelated, { retained: true });
    }
});

test("failed cache persistence leaves visible state and startup mirrors intact for every cached transition", () => {
    for (const [name, field, _key, payload] of examples) {
        const state = { matchedSSID: "", [field]: "previous" };
        const mirrors = { isTun: "previous", isMixin: "previous" };
        const failure = Error("isolated cache unavailable");
        const mutations = owner(
            {
                put() {
                    throw failure;
                }
            },
            mirrors
        );
        assert.throws(
            () => mutations[name](state, payload),
            (error) => error === failure
        );
        assert.equal(state[field], "previous");
        assert.deepEqual(mirrors, { isTun: "previous", isMixin: "previous" });
    }
});

test("SSID overrides remain temporary while unrelated cached preferences still persist", () => {
    const writes = [];
    const mirrors = {};
    const mutations = owner({ put: (...args) => writes.push(args) }, mirrors);
    const state = { matchedSSID: "isolated network" };
    mutations.CHANGE_IS_TUN_ENABLE(state, { isTun: true });
    mutations.CHANGE_IS_MIXIN_ENABLE(state, { isMixin: true });
    mutations.SET_IS_SYSTEM_PROXY_ON(state, { isOn: true });
    assert.deepEqual(writes, []);
    assert.deepEqual(mirrors, { isTun: true, isMixin: true });
    mutations.SET_CURRENT_ROUTE_PATH(state, { path: "/home/server" });
    assert.deepEqual(writes, [[preferenceKeys.CURRENT_ROUTE_PATH, "/home/server"]]);
    state.matchedSSID = "";
    mutations.CHANGE_IS_TUN_ENABLE(state, { isTun: false });
    assert.deepEqual(writes[1], [preferenceKeys.IS_TUN, false]);
    assert.equal(mirrors.isTun, false);
});
