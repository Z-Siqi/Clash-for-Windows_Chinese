"use strict";

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID } = require("node:crypto");
const { EventEmitter } = require("node:events");
const { homePageDependencies } = require("../fixtures/home-page");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");
const { createHomeRuntimeDependencies } = require("../../main/src/renderer/features/home/runtime-composition");
const { createHomeProfileUpdater } = require("../../main/src/renderer/features/home/profile-update-adapter");
const { createHomeDesktopSession } = require("../../main/src/renderer/features/home/desktop-session-adapter");
const { HomeEventSubscriptions } = require("../../main/src/renderer/features/home/event-subscriptions");
const { IPC_CHANNELS } = require("../../main/src/shared/core/ipc/contracts");
const { createNativeActions } = require("../../main/src/renderer/features/renderer-ui/native-actions");

function fixture(showNotifications, language, cancelled = false) {
    const marker = randomUUID();
    const url = `https://example.invalid/${marker}?key=${marker}`;
    const warnings = [],
        notifications = [],
        downloads = [];
    const { notify } = createNativeActions({
        getSettings: () => ({ showNotifications }),
        Notification: class {
            constructor(title, { body }) {
                notifications.push({ title, body });
            }
        }
    });
    const payload = { success: false, message: url, code: "CFW_PROFILE_HTTP", httpStatus: 404 };
    if (cancelled) payload.cancelled = true;
    const labels = createTranslator(language);
    const home = {
        profilesPath: "temporary",
        profileUpdateFailed: {},
        failedProfileTimes: [],
        profiles: { index: 0, files: ["a.yml", "b.yml"].map((time) => ({ time, url, headers: marker, interval: 1 })) }
    };
    const deps = homePageDependencies({
        notify,
        getLanguage: () => labels,
        logger: { warn: (...args) => warnings.push(args) },
        profileFiles: { modificationTimes: async () => ({ "a.yml": 1, "b.yml": 1 }) },
        moment: () => ({
            add() {
                return this;
            },
            isBefore: () => true
        }),
        downloadProfile: async (request) => {
            downloads.push(request);
            if (request.time === "b.yml") throw Error(url);
            return payload;
        }
    });
    const groups = createHomeRuntimeDependencies(deps, {});
    const updater = createHomeProfileUpdater(home, groups.updates);
    const desktop = createHomeDesktopSession(home, groups.desktop);
    return { marker, url, warnings, notifications, downloads, home, updater, desktop, labels };
}

test("the real protocol subscription contains malformed escapes and does not extend quit to rejected installs", async () => {
    const ipc = new EventEmitter(),
        marker = randomUUID(),
        records = [];
    ipc.send = () => {};
    const deps = homePageDependencies({
        electron: { ipcRenderer: ipc },
        notify: (_title, body) => records.push(body),
        logger: { warn: (message) => records.push(message) },
        getLanguage: () => createTranslator(1),
        downloadProfile: async ({ url }) => {
            records.push("download");
            if (url.endsWith("cancel")) return { success: false, cancelled: true };
            if (url.endsWith("failed")) return { success: false, code: "CFW_PROFILE_HTTP", httpStatus: 404 };
            throw Error(marker);
        }
    });
    const groups = createHomeRuntimeDependencies(deps, {}),
        events = new HomeEventSubscriptions(groups.events);
    const desktop = createHomeDesktopSession(
        { profilesPath: "test", settings: {}, quit: async () => records.push("quit") },
        { ...groups.desktop, events }
    );
    desktop.bind();
    for (const suffix of ["%xx", "reject", "cancel", "failed", "skip"]) {
        records.length = 0;
        ipc.emit(IPC_CHANNELS.APP_OPEN, {}, [
            suffix === "skip"
                ? "clash://install-config?url=invalid"
                : `clash://install-config?url=https%3A%2F%2Ffixture.test%2F${marker}%2F${suffix}`,
            "clash://quit"
        ]);
        await new Promise(setImmediate);
        assert.ok(!JSON.stringify(records).includes(marker));
        if (suffix === "%xx") assert.deepEqual(records, ["Home background operation failed"]);
        else if (suffix === "reject")
            assert.deepEqual(records, [
                "download",
                `${createTranslator(1).profileDownloadFailed()} (CFW_PROFILE_DOWNLOAD_FAILED)`
            ]);
        else if (suffix === "failed") {
            const language = createTranslator(1);
            assert.deepEqual(records, [
                "download",
                `${language.downloadProfile()} ${language.failedErrorHTTP()} (404)`,
                "quit"
            ]);
        } else if (suffix === "skip") assert.deepEqual(records, ["quit"]);
        else assert.deepEqual(records, ["download", "quit"]);
    }
    desktop.dispose();
    assert.equal(ipc.listenerCount(IPC_CHANNELS.APP_OPEN), 0);
});

test("an explicit cancellation cannot turn into a failed update or install notification when a message is present", async () => {
    const f = fixture(true, 1, true);
    await f.updater.update();
    assert.ok(f.downloads.every((entry) => entry.cancelToken === undefined));
    assert.deepEqual(f.home.failedProfileTimes, ["b.yml"]);
    assert.deepEqual(Object.keys(f.home.profileUpdateFailed), ["b.yml"]);
    assert.equal(f.warnings.length, 1);
    assert.equal(f.notifications.length, 1);
    assert.ok(f.notifications[0].body.includes(f.labels.profileDownloadFailed()));
    await f.desktop.open([`clash://install-config?url=${encodeURIComponent(f.url)}`]);
    assert.equal(f.downloads[2].cancelToken, undefined);
    assert.equal(f.notifications.length, 1);
    assert.ok(!JSON.stringify([f.warnings, f.notifications]).includes(f.marker));
});

test("protocol outcomes respect notification settings and retain a safe in-app explanation after application fails", async () => {
    for (const show of [true, false])
        for (const outcome of ["success", "refused", "lost", "changed", "cancelled", "superseded"]) {
            const f = fixture(show, show ? 0 : 1);
            f.desktop.dependencies.download = async () => ({ success: true, targetIndex: 0, targetTime: "b.yml" });
            const requests = [];
            f.home.changeProfileIndex = async () => {
                assert.fail("premature numeric save");
            };
            f.home.refreshProfile = async (options) => {
                requests.push(options);
                if (outcome === "changed") f.home.profilesPath = "other";
                if (outcome === "lost") throw Error(f.url);
                return {
                    success: outcome === "success",
                    message: f.url,
                    cancelled: outcome === "cancelled",
                    superseded: outcome === "superseded"
                };
            };
            await f.desktop.open([`clash://install-config?url=${encodeURIComponent(f.url)}`]);
            assert.deepEqual(requests, [{ candidate: { directory: "temporary", url: f.url, time: "b.yml" } }]);
            const silent = ["changed", "cancelled", "superseded"].includes(outcome);
            assert.equal(f.notifications.length, Number(show && !silent));
            if (!silent && outcome !== "success") {
                const note = f.labels.profileDownloadIncomplete();
                assert.ok(JSON.stringify(f.home.profileActivation).includes(note));
                if (show) assert.equal(f.notifications[0].body, note);
            }
            assert.ok(!JSON.stringify([f.warnings, f.notifications, f.home.profileActivation]).includes(f.marker));
        }
});

test("scheduled subscription feedback keeps duplicate identities and status but never shows a URL or header", async () => {
    for (const enabled of [true, false]) {
        const f = fixture(enabled, 1);
        await f.updater.update();
        assert.equal(f.downloads.length, 2);
        assert.ok(f.downloads.every((entry) => entry.headersString === f.marker && entry.url === f.url));
        assert.deepEqual(f.home.failedProfileTimes, ["a.yml", "b.yml"]);
        assert.deepEqual(Object.keys(f.home.profileUpdateFailed), ["a.yml", "b.yml"]);
        assert.equal(f.warnings.length, 2);
        assert.equal(f.notifications.length, enabled ? 2 : 0);
        assert.ok(!JSON.stringify([f.warnings, f.notifications]).includes(f.marker));
        if (enabled) {
            assert.ok(f.notifications[0].body.includes("404"));
            assert.ok(f.notifications[1].body.includes(f.labels.profileDownloadFailed()));
        }
        f.home.isAppSuspend = true;
        await f.updater.update();
        assert.equal(f.downloads.length, 2);
    }
});

test("scheduled application failures remain visible without mixing them with a later download error", async () => {
    for (const rejection of [true, false]) {
        const f = fixture(true, 1);
        f.home.profileActivation = { phase: "applied", directory: f.home.profilesPath, runningTime: "a.yml" };
        f.home.failedProfileTimes = ["a.yml"];
        f.home.profileUpdateFailed = { "a.yml": 1 };
        f.updater.dependencies.actions.download = async ({ time }) =>
            time === "a.yml"
                ? { success: true, targetTime: time }
                : { success: false, code: "CFW_PROFILE_HTTP", httpStatus: 404, message: f.url };
        f.home.refreshProfile = async () => {
            if (rejection) throw Error(f.url);
            return { success: false, message: f.url };
        };
        await f.updater.update();
        assert.equal(f.home.profileActivation.message, f.labels.profileDownloadIncomplete());
        if (rejection) assert.equal(f.home.profileActivation.phase, "unknown");
        assert.deepEqual(f.home.failedProfileTimes, ["b.yml"]);
        assert.deepEqual(Object.keys(f.home.profileUpdateFailed), ["b.yml"]);
        assert.equal(f.notifications.length, 1);
        assert.match(f.notifications[0].body, /404/);
        assert.ok(!JSON.stringify([f.notifications, f.warnings, f.home.profileActivation]).includes(f.marker));
    }
});

test("install-config notifications preserve the status only and respect the notification preference", async () => {
    for (const enabled of [true, false]) {
        const f = fixture(enabled, 0);
        const args = [`clash://install-config?url=${encodeURIComponent(f.url)}`];
        await f.desktop.open(args);
        assert.equal(f.downloads.length, 1);
        assert.ok(f.downloads[0].url === f.url);
        assert.equal(f.notifications.length, enabled ? 1 : 0);
        assert.ok(!JSON.stringify([f.warnings, f.notifications]).includes(f.marker));
        if (enabled) assert.ok(f.notifications[0].body.includes("404"));
        f.desktop.dependencies.download = async () => {
            throw Error(f.url);
        };
        await f.desktop.open(args);
        assert.equal(f.notifications.length, enabled ? 2 : 0);
        assert.ok(!JSON.stringify([f.warnings, f.notifications]).includes(f.marker));
        if (enabled) assert.ok(f.notifications[1].body.includes(f.labels.profileDownloadFailed()));
    }
});
