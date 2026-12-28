"use strict";

const { setTimeout: wait } = require("node:timers/promises");

// Update All visits the rows already published when it is clicked. A slow
// download must not spend that one click on the previous, local-only list.
module.exports = async function exerciseSubscription({
    controllerRequests,
    click,
    inspect,
    readSaved,
    now = () => performance.now(),
    sleep = wait
}) {
    const deadline = now() + 10000;
    const remaining = () => {
        const ms = deadline - now();
        if (ms <= 0) throw Error("Subscription selection deadline exceeded");
        return ms;
    };
    const observations = [];
    let committed;
    for (const version of [1, 2]) {
        const start = controllerRequests.length;
        const requests = () =>
            controllerRequests
                .slice(start)
                .filter((item) => item.url === "/profile.yaml" || (item.method === "PUT" && item.url === "/configs"));
        remaining();
        const clickedAt = now();
        if (!(await click(version))) throw Error("Subscription button unavailable");
        // Keep both original 2s samples, then observe without clicking again.
        await sleep(Math.min(2000, remaining()));
        const sample = requests();
        const observation = {
            sampledMs: Math.round(now() - clickedAt),
            gets: sample.filter((item) => item.method === "GET").length,
            puts: sample.filter((item) => item.method === "PUT").length
        };
        for (;;) {
            remaining();
            const view = await inspect();
            if (view.alert) throw Error("Unexpected subscription operation alert");
            const [get, put, extra] = requests();
            if (
                extra ||
                (get &&
                    (get.method !== "GET" || get.profileVersion !== version || (get.status && get.status !== 200))) ||
                (put &&
                    (put.method !== "PUT" ||
                        put.url !== "/configs" ||
                        put.profileVersion !== version ||
                        (put.status && put.status !== 204)))
            )
                throw Error("Unexpected subscription request sequence");
            if (
                get?.status === 200 &&
                put?.status === 204 &&
                view.time &&
                !view.busy &&
                view.applied &&
                view.assigned &&
                view.highlighted
            ) {
                // Read the active file once per settled revision, never on every poll.
                const saved = readSaved();
                if (
                    (committed && committed.time !== view.time) ||
                    saved?.time !== view.time ||
                    saved.version !== version
                )
                    throw Error("Subscription selection or saved revision differs");
                committed = { time: saved.time, version: saved.version };
                remaining();
                observations.push({ ...observation, settledMs: Math.round(now() - clickedAt) });
                break;
            }
            await sleep(Math.min(50, remaining()));
        }
    }
    return { time: committed.time, version: committed.version, observations };
};
