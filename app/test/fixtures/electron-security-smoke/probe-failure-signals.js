"use strict";

// Installed only in the fixture's private world. Observe failures without
// preventing browser defaults or collecting messages, URLs or console payloads.
function installUiFailureSignals(runUiProbe) {
    if (globalThis.__cfwUiFailureSignals) return true;
    const counts = { error: 0, rejection: 0 };
    const failures = [];
    const pending = new Set();
    function record(kind, reason) {
        counts[kind]++;
        if (failures.length + pending.size >= 16) return;
        const task = runUiProbe(
            async () => {
                throw reason;
            },
            () => globalThis.__cfwUiOperation
        ).then((proof) => {
            if (!proof.ok) failures.push({ signal: kind, ...proof.failure });
        });
        pending.add(task);
        task.then(
            () => pending.delete(task),
            () => pending.delete(task)
        );
    }
    window.addEventListener("error", (event) => record("error", event.error));
    window.addEventListener("unhandledrejection", (event) => record("rejection", event.reason));
    globalThis.__cfwUiFailureSignals = {
        async snapshot() {
            await Promise.allSettled([...pending]);
            return {
                installed: true,
                errorCount: counts.error,
                rejectionCount: counts.rejection,
                failures: failures.slice(-4)
            };
        }
    };
    return true;
}

module.exports = { installUiFailureSignals };
