// @ts-check
"use strict";

const { ProfileDownloadJobs } = require("../../main/src/main/features/profiles/profile-download-jobs");
const { ProfileDownloadSnapshot } = require("../../main/src/main/features/profiles/profile-download-snapshot");

/** @param {import("../../main/src/main/features/profiles/profile-download-jobs").DownloadJobDependencies} jobs
 * @param {import("../../main/src/main/features/profiles/profile-download-snapshot").SnapshotDependencies} storage */
function checkProfileDownloadHost(jobs, storage) {
    const reader = new ProfileDownloadSnapshot(storage);
    const controller = new ProfileDownloadJobs(jobs);
    const request = reader.validate({ home: "temporary", url: "https://example.invalid/", headersString: "" });
    controller.start(
        {},
        1,
        (current) => reader.read(request, current),
        () => true
    );
    const invalidPreparation = async () => "untrusted policy";
    // @ts-expect-error A privileged worker receives a validated saved snapshot, never renderer text.
    controller.start({}, 2, invalidPreparation, () => true);
    // @ts-expect-error Snapshot preparation requires an explicit subscription request.
    reader.read({ home: "temporary" });
    const invalidClock = { ...jobs, clock: { schedule: jobs.clock.schedule } };
    // @ts-expect-error Job ownership includes cancellation of every scheduled deadline.
    new ProfileDownloadJobs(invalidClock);
}

module.exports = { checkProfileDownloadHost };
