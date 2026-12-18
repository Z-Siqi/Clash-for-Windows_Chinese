"use strict";

const { homeWorkflow } = require("../fixtures/home-workflow");

const { test } = require("node:test");
const assert = require("node:assert/strict");
const { homePage } = require("../fixtures/home-page");
const {
    createUpdateFeed,
    assetName,
    legacyWindowsAssetName
} = require("../../main/src/shared/core/release/release-info");
const { createGeneralPageWorkflow } = require("../../main/src/renderer/features/clash-core/general-page-workflow");
const { createTranslator } = require("../../main/src/shared/core/i18n/language");

for (const legacy of [false, true]) {
    test(`production update check recognizes the ${legacy ? "compatibility" : "regular"} Windows installer and compares four-part versions`, async () => {
        const feed = createUpdateFeed({
            version: "0.2039.4.1",
            displayVersion: "Opt-4.1",
            targets: [legacy ? { target: "win-x64", format: "legacy" } : "win-x64"]
        });
        const page = homePage({
            runtimeProcess: { platform: "win32", arch: "x64" },
            electron: { ipcRenderer: { invoke: async () => "0.20.39.9" }, shell: {} },
            publicContent: { getUpdate: async () => ({ status: 200, data: feed }) }
        });
        const vm = { portableMode: false };
        await page.methods.checkForUpdate.call(vm);
        assert.equal(vm.newVersionInfo.url, feed.assets[0].browser_download_url);
        assert.equal(
            feed.assets[0].name,
            legacy
                ? legacyWindowsAssetName(feed.tag_name)
                : assetName("win-x64", feed.tag_name, false, feed.display_version)
        );
        assert.equal(vm.newVersionInfo.version, "0.2039.4.1");
        assert.equal(vm.newVersionInfo.displayVersion, "Opt-4.1");
    });
}

test("a larger display label alone does not trigger an update", async () => {
    const feed = createUpdateFeed({ displayVersion: "Opt-999" });
    const page = homePage({
        runtimeProcess: { platform: "win32", arch: "x64" },
        electron: { ipcRenderer: { invoke: async () => feed.tag_name }, shell: {} },
        publicContent: { getUpdate: async () => ({ status: 200, data: feed }) }
    });
    const vm = { portableMode: false };
    await page.methods.checkForUpdate.call(vm);
    assert.equal(vm.newVersionInfo, undefined);
});

test("manual update checks report HTTP and transport failures without claiming the current version is latest", async () => {
    for (const locale of [0, 1]) {
        const labels = createTranslator(locale);
        for (const getUpdate of [
            async () => ({ status: 503 }),
            async () => {
                throw Error("network unavailable");
            }
        ]) {
            const home = homePage({ publicContent: { getUpdate } });
            const oldInfo = { url: "previous-result" },
                state = { newVersionInfo: oldInfo };
            const alerts = [];
            const workflow = createGeneralPageWorkflow({
                cache: { get() {} },
                keys: {},
                getLanguage: () => labels,
                platform: { isMacOS: () => false }
            });
            await workflow.methods.openGithubRelease.call({
                ...homeWorkflow({ ...state, checkForUpdate: () => home.methods.checkForUpdate.call(state) }),
                $alert: async (options) => alerts.push(options),
                $select() {
                    assert.fail("failed checks must not offer stale downloads");
                }
            });
            assert.equal(alerts.length, 1);
            assert.equal(alerts[0].content, labels.updateCheckFailed());
            assert.equal(state.newVersionInfo, oldInfo);
        }
    }
});

test("General's supported update choices open or copy the selected release page", async () => {
    for (const locale of [0, 1]) {
        const labels = createTranslator(locale),
            opened = [],
            copied = [];
        const feed = createUpdateFeed({ version: "0.2039.4.1", displayVersion: "Opt-4.1", targets: ["win-x64"] });
        const page = homePage({
            runtimeProcess: { platform: "win32", arch: "x64" },
            electron: { ipcRenderer: { invoke: async () => "0.20.39.9" }, shell: {} },
            publicContent: { getUpdate: async () => ({ status: 200, data: feed }) }
        });
        const state = { portableMode: false };
        state.checkForUpdate = () => page.methods.checkForUpdate.call(state);
        const workflow = createGeneralPageWorkflow({
            cache: { get() {} },
            keys: {},
            getLanguage: () => labels,
            platform: { isMacOS: () => false },
            electron: {
                shell: { openExternal: async (url) => opened.push(url) },
                clipboard: { writeText: (value) => copied.push(value) },
                ipcRenderer: {
                    invoke() {
                        assert.fail("The supported update action does not install packages");
                    }
                }
            }
        });
        for (const selection of [0, 1]) {
            await workflow.methods.openGithubRelease.call({
                ...homeWorkflow(state),
                $alert() {
                    assert.fail("The newer release should offer its choices");
                },
                $select: async (options) => {
                    assert.deepEqual(options.items, [labels.download(), labels.copyURL(), labels.cancel()]);
                    return [selection];
                }
            });
        }
        assert.equal(opened.length, 1);
        assert.deepEqual(copied, opened);
        assert.match(opened[0], /\/releases\/tag\/0\.2039\.4\.1$/);
    }
});
