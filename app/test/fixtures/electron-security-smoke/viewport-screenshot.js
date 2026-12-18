"use strict";

// Serialized into the private browser world. Hold the proven viewport until
// capturePage has completed; a fixed delay cannot synchronize the compositor.
async function captureViewportStage(name, ready, { enabled = false, timeoutMs = 8000 } = {}) {
    const deadline = performance.now() + timeoutMs;
    const timeout = () => Error("Viewport screenshot timed out");
    function paint() {
        const remaining = deadline - performance.now();
        if (remaining <= 0) return Promise.reject(timeout());
        return new Promise((resolve, reject) => {
            let frame;
            const timer = setTimeout(() => {
                cancelAnimationFrame(frame);
                reject(timeout());
            }, remaining);
            frame = requestAnimationFrame(() => {
                clearTimeout(timer);
                resolve();
            });
        });
    }
    await paint();
    await paint();
    while (!ready()) await paint();
    if (!enabled) return;
    globalThis.__cfwScreenshotCaptured = "";
    globalThis.__cfwScreenshotStage = name;
    try {
        while (globalThis.__cfwScreenshotCaptured !== name) {
            if (!ready()) throw Error("Viewport changed before screenshot completed");
            await paint();
        }
        if (!ready()) throw Error("Viewport changed before screenshot completed");
    } finally {
        if (globalThis.__cfwScreenshotStage === name) globalThis.__cfwScreenshotStage = "";
    }
}

module.exports = { captureViewportStage };
