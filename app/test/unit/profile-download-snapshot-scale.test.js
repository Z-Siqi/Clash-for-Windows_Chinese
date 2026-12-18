"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { ProfileDownloadSnapshot } = require("../../main/src/main/features/profiles/profile-download-snapshot");
const { validateProfiles } = require("../../main/src/shared/features/profiles/profiles-repository");

function fixture(count, escaped) {
    const home = path.resolve("snapshot-home");
    const folder = path.join(home, "profiles");
    const files = Array.from({ length: count }, (_, index) => ({
        time: `profile-${index}.yml`,
        url: "https://example.test/shared"
    }));
    const calls = [];
    const snapshot = new ProfileDownloadSnapshot({
        paths: path,
        storage: {
            async realpath(file) {
                calls.push(file);
                return file === escaped ? path.resolve("outside", path.basename(file)) : file;
            },
            settings: { loadAsync: async () => ({}) },
            profiles: { loadAsync: async () => validateProfiles({ files, index: 0 }) },
            readText: async () => "{}"
        },
        serialization: { parse: JSON.parse },
        environment: { homes: [home], tempDirectory: path.join(home, "temp"), platform: process.platform },
        policy: { timeout: () => 100, timeoutMessage: () => "timeout" }
    });
    const request = { home, url: files[0].url, headersString: "", language: 0, time: files[0].time };
    return { snapshot, request, calls, folder, files };
}

test("snapshot path checks stay constant as the saved index grows", async () => {
    const counts = [];
    for (const size of [10, 100, 500]) {
        const { snapshot, request, calls, folder, files } = fixture(size);
        const result = await snapshot.read(request);
        assert.equal(result.payload.app.profiles.files.length, size);
        assert.ok(calls.includes(path.join(folder, "profile-0.yml")));
        assert.ok(calls.includes(path.join(folder, "profile-0.base.yml")));
        assert.ok(calls.includes(path.join(folder, "profile-0.change.yml")));
        assert.ok(!calls.includes(path.join(folder, files[1].time)));
        counts.push(calls.length);
        calls.length = 0;
        const { time: _time, ...create } = request;
        await snapshot.read(create);
        assert.ok(!calls.some((file) => file.startsWith(path.join(folder, "profile-"))));
    }
    assert.deepEqual(counts, [counts[0], counts[0], counts[0]]);
});

test("snapshot rejects an escaping selected sidecar and changed identity", async () => {
    const { snapshot, request, folder } = fixture(
        10,
        path.join(path.resolve("snapshot-home"), "profiles", "profile-0.change.yml")
    );
    await assert.rejects(snapshot.read(request), /escapes/);
    await assert.rejects(snapshot.read({ ...request, url: "https://example.test/changed" }), {
        code: "CFW_PROFILE_TARGET_CHANGED"
    });
    assert.ok(folder);
});
