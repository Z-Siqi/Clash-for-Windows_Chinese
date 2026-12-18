"use strict";

function samplingOptions(environment) {
    const snapshotCount = Number(environment.CFW_ACCEPTANCE_SNAPSHOTS ?? 5);
    if (!Number.isInteger(snapshotCount) || snapshotCount < 5 || snapshotCount > 3600)
        throw Error("CFW_ACCEPTANCE_SNAPSHOTS must be an integer in 5..3600");
    // One snapshot is offered each second. Include scheduling headroom in both watchdogs.
    return { snapshotCount, extraTimeoutMs: (snapshotCount - 5) * 1500 };
}
module.exports = { samplingOptions };
