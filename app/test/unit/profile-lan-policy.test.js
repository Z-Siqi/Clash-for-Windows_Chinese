"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { createClashApi } = require("../../main/src/shared/core/network/clash-api");
const { lanForProfile, invalidLanField } = require("../../main/src/shared/core/network/profile-lan-policy");

const allowed = "lan-allowed-ips",
    denied = "lan-disallowed-ips";
function fixture() {
    const state = { [allowed]: ["10.0.0.0/8", "2001:db8::/32"], [denied]: ["10.1.2.0/24"] };
    const calls = [];
    const client = {
        async get(url) {
            calls.push(["GET", url]);
            return { status: 200, data: structuredClone(state) };
        },
        async put(url, body) {
            calls.push(["PUT", url, body]);
            return { status: 204 };
        },
        async patch(url, body) {
            calls.push(["PATCH", url, body]);
            Object.assign(state, body);
            return { status: 204 };
        }
    };
    const api = createClashApi({ getClient: () => client });
    const apply = (config = {}, core = "mihomo") =>
        api.putConfig({ payload: "rules: []", ...lanForProfile(config, core) });
    return { state, calls, client, apply };
}
test("prefix validation accepts both IP families and rejects malformed restrictions before submission", () => {
    assert.equal(
        invalidLanField({ [allowed]: ["::/0", "::ffff:192.0.2.1/128", "0.0.0.0/0"], [denied]: [] }),
        undefined
    );
    for (const key of [allowed, denied])
        for (const value of ["private", {}, [0], ["host/16"], ["123::/129"], ["192.0.2.1/33"], ["::1/0/0"]])
            assert.equal(invalidLanField({ [key]: value }), key);
});
test("profile lists only narrow local LAN access and restore it without enabling listeners or trusting remote fields", async () => {
    const { state, calls, apply } = fixture();
    const saved = structuredClone(state);
    await apply({
        [allowed]: ["10.0.0.0/16", "::/0", "192.0.2.0/24"],
        [denied]: ["10.2.0.0/16"],
        "allow-lan": true,
        "mixed-port": 9
    });
    assert.deepEqual(state, { [allowed]: ["10.0.0.0/16", "2001:db8::/32"], [denied]: ["10.1.2.0/24", "10.2.0.0/16"] });
    assert.deepEqual(
        calls.map((c) => c[0]),
        ["PUT", "GET", "PATCH", "GET"]
    );
    assert.deepEqual(calls[0][2], { payload: "rules: []" });
    assert.deepEqual(Object.keys(calls[2][2]), [allowed, denied]);
    await apply({ [allowed]: ["192.0.2.0/24"] });
    assert.deepEqual(state[allowed], []);
    assert.ok(state[denied].includes("::/0") && state[denied].includes("0.0.0.0/0"));
    await apply();
    assert.deepEqual(state, saved);
    calls.length = 0;
    await apply({ [allowed]: ["0.0.0.0/0"] }, "clash");
    assert.deepEqual(
        calls.map((c) => c[0]),
        ["PUT"]
    );
});
test("restoration preserves external changes and a failed LAN readback cannot replay the accepted PUT", async () => {
    const { state, calls, client, apply } = fixture();
    await apply({ [denied]: ["10.0.0.0/8"] });
    state[allowed] = ["10.0.0.0/16"];
    const external = structuredClone(state);
    await apply();
    assert.deepEqual(state, external);
    client.patch = async () => ({ status: 204 });
    for (const value of [["10.0.0.0/24"], ["host/16"], "private", ["123::/129"]]) {
        calls.length = 0;
        assert.deepEqual(await apply({ [allowed]: value }), { status: 204, data: { lanUnconfirmed: true } });
        assert.equal(calls.filter((c) => c[0] === "PUT").length, 1);
        assert.deepEqual(state, external);
    }
});
