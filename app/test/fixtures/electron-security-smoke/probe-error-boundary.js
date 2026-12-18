"use strict";

// This function is serialized into the private browser world. Never return an
// exception message, arbitrary code, URL or complete stack from page execution.
async function runUiProbe(operation, readStage) {
    try {
        return { ok: true, value: await operation() };
    } catch (error) {
        const stages = new Set([
            "connections",
            "logs",
            "settings",
            "security-url-editor",
            "security-origin-editor",
            "security-limit-editor",
            "security-advertisements",
            "security-compatibility",
            "settings-navigation",
            "settings-code-editor",
            "profiles-editors",
            "profiles-context",
            "profiles-diff-selector",
            "profiles-diff-editor",
            "window-controls",
            "general-controls",
            "mixin-initial",
            "mixin-default-enable",
            "mixin-default-disable",
            "mixin-legacy-enable",
            "mixin-invalid-alert",
            "mixin-declarative-enable",
            "mixin-tun-override",
            "mixin-restore",
            "tap-controls",
            "profiles-locks"
        ]);
        const codes = new Set([
            "CFW_SETTINGS_PERSIST_FAILED",
            "CFW_UI_PROFILE_FADE",
            "CFW_PROFILES_READ_PERMISSION",
            "CFW_PROFILE_DOWNLOAD_FAILED"
        ]);
        function property(key) {
            try {
                return error && typeof error === "object" ? error[key] : undefined;
            } catch (_unreadable) {
                return undefined;
            }
        }
        let rawStage;
        try {
            rawStage = readStage();
        } catch (_unreadable) {
            /* Missing renderer state cannot expose private data. */
        }
        const name = property("name");
        const kind = ["TypeError", "RangeError", "SyntaxError", "Error"].includes(name) ? name : "ThrownValue";
        const rawCode = property("code");
        const code = codes.has(rawCode) ? rawCode : error == null ? "UI_EMPTY_REJECTION" : "UI_PROBE_REJECTED";
        const rawStack = property("stack");
        const location = typeof rawStack === "string" ? /<anonymous>:\d+:\d+/.exec(rawStack)?.[0] || "" : "";
        const failure = { stage: stages.has(rawStage) ? rawStage : "unknown", kind, code, location };
        if (rawStage === "profiles-locks" && code === "CFW_UI_PROFILE_FADE") {
            const labels = new Set([
                "initial",
                "fast-pending",
                "fast-complete",
                "slow-start",
                "slow-delay",
                "slow-fading",
                "slow-faded",
                "recovering",
                "recovered"
            ]);
            try {
                const samples = property("samples");
                if (Array.isArray(samples))
                    failure.fade = samples
                        .slice(0, 64)
                        .filter(
                            (sample) =>
                                Array.isArray(sample) &&
                                labels.has(sample[0]) &&
                                typeof sample[1] === "number" &&
                                Number.isFinite(sample[1]) &&
                                sample[1] >= 0 &&
                                sample[1] <= 1 &&
                                typeof sample[2] === "number" &&
                                Number.isFinite(sample[2]) &&
                                sample[2] >= 0 &&
                                sample[2] <= 210000
                        )
                        .map((sample) => {
                            const result = [sample[0], Math.round(sample[1] * 10000) / 10000, Math.round(sample[2])];
                            const rawState = sample[3];
                            if (rawState && typeof rawState === "object" && !Array.isArray(rawState)) {
                                const state = {};
                                for (const key of ["isConnected", "blocked", "itemCur", "proxyBusy"])
                                    if (typeof rawState[key] === "boolean") state[key] = rawState[key];
                                for (const key of ["selectedIndex", "loadingCount"]) {
                                    const number = rawState[key];
                                    if (
                                        Number.isInteger(number) &&
                                        number >= (key === "selectedIndex" ? -1 : 0) &&
                                        number <= 100000
                                    )
                                        state[key] = number;
                                }
                                if (Object.keys(state).length) result.push(state);
                            }
                            return result;
                        });
            } catch (_unreadable) {
                /* Malformed optional samples cannot expose renderer data. */
            }
        }
        return { ok: false, failure };
    }
}

module.exports = { runUiProbe };
