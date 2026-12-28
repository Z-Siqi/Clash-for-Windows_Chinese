"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
if (!globalThis.crypto) globalThis.crypto = require("node:crypto").webcrypto;
const { createProfileDownloadClient } = require("../../main/src/renderer/core/native/profile-download-client");
const {
    ProfileStateTransitions
} = require("../../main/src/renderer/features/application-state/profile-state-transitions");
const url = "https://example.invalid/same";
function fixture(change = () => {}, receipt = { sourceDigest: "1".repeat(64) }) {
    const files = [
        { time: "a.yml", url },
        { time: "b.yml", url }
    ];
    const app = { profiles: { files, index: 1 }, profilesPath: "profiles", clashPath: "fixture" };
    const calls = [];
    const transitions = new ProfileStateTransitions();
    const client = createProfileDownloadClient({
        getLanguage: () => 0,
        store: {
            state: { app },
            dispatch(name, payload) {
                calls.push(payload.time);
                const last = app.profiles;
                transitions.bindings()[name](app, payload);
                return app.profiles !== last;
            }
        },
        ipcRenderer: {
            async invoke(_channel, request) {
                const profile = { ...files[1], homeWeb: "updated" };
                change(app, profile);
                return {
                    ...receipt,
                    result: { success: true, targetIndex: 1 },
                    mutations: [{ type: "CHANGE_PROFILE", payload: { profile } }]
                };
            }
        }
    });
    return { client, calls, app };
}
test("an existing download without a usable body receipt cannot publish or claim activation", async () => {
    for (const receipt of [{}, { sourceDigest: "unexpected" }, { sourceDigest: 0 }]) {
        const { client, calls } = fixture(undefined, receipt);
        const result = await client.downloadProfile({ url, time: "b.yml" });
        assert.equal(result.code, "CFW_PROFILE_METADATA_UNCONFIRMED");
        assert.equal(result.success, false);
        assert.deepEqual(calls, []);
        assert.equal(result.message.includes("unexpected"), false);
    }
});
test("duplicate URL metadata follows the returned identity, never the first URL", async () => {
    const { client, calls, app } = fixture();
    const result = await client.downloadProfile({ url, time: "b.yml" });
    assert.deepEqual(calls, ["b.yml"]);
    assert.equal(result.targetIndex, 1);
    assert.equal(app.profiles.files[1].homeWeb, "updated");
    assert.equal(app.profiles.files[0].homeWeb, undefined);
});
test("late downloads cannot patch another entry or another directory", async () => {
    for (const change of [
        (app) => app.profiles.files.pop(),
        (app) => {
            app.profiles.files[1].url = "changed";
        },
        (app) => {
            app.profilesPath = "other";
        },
        (_app, profile) => {
            profile.time = "a.yml";
        }
    ]) {
        const { client, calls } = fixture(change);
        assert.equal((await client.downloadProfile({ url, time: "b.yml" })).success, false);
        assert.deepEqual(calls, []);
    }
});
test("queued download patches recheck URL after a pending edit", () => {
    const { app } = fixture();
    const original = app.profiles;
    new ProfileStateTransitions().patch(app, { time: "b.yml", expectedUrl: "changed", patch: { homeWeb: "stale" } });
    assert.equal(app.profiles, original);
    new ProfileStateTransitions().patch(app, {
        time: "b.yml",
        expectedUrl: url,
        matchesSource: () => false,
        patch: { homeWeb: "stale" }
    });
    assert.equal(app.profiles, original);
});

test("pasting a duplicate address never silently chooses a subscription", async () => {
    const { client, calls } = fixture();
    assert.equal((await client.downloadProfile({ url })).code, "CFW_PROFILE_AMBIGUOUS");
    assert.deepEqual(calls, []);
});
