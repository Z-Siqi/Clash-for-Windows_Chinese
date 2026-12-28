"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { once } = require("node:events");
const { createLoopbackController } = require("../fixtures/electron-security-smoke/loopback-controller");

test("the smoke controller distinguishes subscription versions and completed responses without retaining payloads", async (t) => {
    const fixture = createLoopbackController();
    const { controllerServer, controllerRequests } = fixture;
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    t.after(() => {
        agent.destroy();
        fixture.close();
    });
    controllerServer.listen(0, "127.0.0.1");
    await once(controllerServer, "listening");
    async function request(path, payload) {
        const req = http.request({
            host: "127.0.0.1",
            port: controllerServer.address().port,
            method: payload ? "PUT" : "GET",
            path,
            agent
        });
        const response = once(req, "response");
        req.end(payload ? JSON.stringify({ payload }) : undefined);
        const [res] = await response;
        const chunks = [];
        for await (const chunk of res) chunks.push(chunk);
        return Buffer.concat(chunks).toString();
    }
    for (let version = 1; version <= 2; version++) {
        await request("/configs", await request("/profile.yaml"));
    }
    await request("/configs", "other: fixture-only-marker\n");
    assert.deepEqual(
        controllerRequests.map(({ profileVersion, status }) => [profileVersion, status]),
        [
            [1, 200],
            [1, 204],
            [2, 200],
            [2, 204],
            [0, 204]
        ]
    );
    assert.equal(JSON.stringify(controllerRequests).includes("fixture-only-marker"), false);
});

// Time advances only at an observation. No simulated click supplies its own
// success: publication, the two controller requests and the disk can disagree.
function scenario(delays, change = () => {}) {
    const exercise = require("../fixtures/electron-security-smoke/profile-subscription");
    const clicks = [],
        controllerRequests = [];
    let now = 0,
        at = 0,
        published = false;
    const current = { time: "remote", busy: false, applied: true, assigned: true, highlighted: true, alert: false };
    const disk = { time: "remote", version: 0 };
    const run = () =>
        exercise({
            controllerRequests,
            now: () => now,
            click(version) {
                clicks.push([version, now]);
                at = now + delays[version - 1];
                published = false;
                return true;
            },
            sleep(ms) {
                now += ms;
                if (published || now < at) return;
                published = true;
                const version = clicks.length;
                disk.version = version;
                controllerRequests.push(
                    { method: "GET", url: "/profile.yaml", profileVersion: version, status: 200 },
                    { method: "PUT", url: "/configs", profileVersion: version, status: 204 }
                );
                change({ version, controllerRequests, current, disk });
            },
            inspect: () => (published ? current : { ...current, time: undefined }),
            readSaved: () => disk
        });
    return { run, clicks, elapsed: () => now };
}

test("smoke clicks exactly once per version after each download has settled", async () => {
    for (const delay of [250, 2600]) {
        const h = scenario([delay, delay]);
        const { observations } = await h.run();
        const settled = Math.max(delay, 2000);
        assert.deepEqual(h.clicks, [
            [1, 0],
            [2, settled]
        ]);
        assert.equal(h.elapsed(), 2 * settled);
        const count = delay > 2000 ? 0 : 1;
        assert.deepEqual(
            observations.map(({ gets, puts }) => [gets, puts]),
            [
                [count, count],
                [count, count]
            ]
        );
    }
});

test("smoke shares one monotonic deadline and never updates a missing subscription", async () => {
    for (const delays of [
        [Infinity, 0],
        [7000, 3500]
    ]) {
        const h = scenario(delays);
        await assert.rejects(h.run, /deadline/);
        assert.equal(h.elapsed(), 10000);
        assert.equal(h.clicks.length, Number.isFinite(delays[0]) ? 2 : 1);
    }
});

test("smoke rejects wrong, missing and duplicate requests in their own action", async () => {
    for (const edit of [
        (events) => events.push(events.at(-1)),
        (events) => events.unshift(events[0]),
        (events) => events.pop(),
        (events) => events.reverse(),
        (events) => (events[0].profileVersion = 2),
        (events) => (events[1].profileVersion = 0),
        (events) => (events[0].status = 503),
        (events) => (events[1].status = 200)
    ]) {
        const h = scenario([50, 50], ({ controllerRequests }) => edit(controllerRequests));
        await assert.rejects(h.run, /subscription/i);
        assert.equal(h.clicks.length, 1);
    }
});

test("smoke requires the same selected, highlighted and committed item after Update All", async () => {
    for (const change of [
        ({ current }) => (current.applied = false),
        ({ current }) => (current.assigned = false),
        ({ current }) => (current.highlighted = false),
        ({ current }) => (current.busy = true),
        ({ current }) => (current.alert = true),
        ({ current, disk }) => (current.time = disk.time = "other"),
        ({ disk }) => (disk.time = "other"),
        ({ disk }) => (disk.version = 1),
        ({ controllerRequests }) => (controllerRequests.at(-1).profileVersion = 1)
    ]) {
        const h = scenario([50, 50], (data) => {
            if (data.version === 2) change(data);
        });
        await assert.rejects(h.run, /subscription/i);
        assert.deepEqual(h.clicks, [
            [1, 0],
            [2, 2000]
        ]);
    }
});
